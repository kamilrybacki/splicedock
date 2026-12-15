// A `lookup` hook for node:https that validates every address DNS returns before
// the socket connects. The connection then uses exactly those addresses, so a
// DNS rebind between check and connect cannot reach a private target.

import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import { isIP } from 'node:net';
import { isBlockedAddress } from './address-guard.js';

export type Resolver = (host: string, options: { family: number }) => Promise<LookupAddress[]>;

export type GuardedLookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

export type GuardedLookup = (hostname: string, options: LookupOptions, callback: GuardedLookupCallback) => void;

const blockedError = (): NodeJS.ErrnoException => {
  const error = new Error('blocked address') as NodeJS.ErrnoException;
  error.code = 'EBLOCKED';
  return error;
};

const defaultResolve: Resolver = (host, options) =>
  new Promise((resolve, reject) => {
    dnsLookup(host, { all: true, family: options.family }, (err, addresses) => {
      if (err) reject(err);
      else resolve(addresses);
    });
  });

const deliver = (
  addresses: readonly LookupAddress[],
  all: boolean,
  callback: GuardedLookupCallback,
): void => {
  if (all) callback(null, [...addresses]);
  else callback(null, addresses[0].address, addresses[0].family);
};

const fail = (all: boolean, callback: GuardedLookupCallback): void => {
  if (all) callback(blockedError(), []);
  else callback(blockedError(), '', 0);
};

export function createGuardedLookup(resolve: Resolver = defaultResolve): GuardedLookup {
  return (hostname, options, callback) => {
    const all = options.all === true;
    const family = typeof options.family === 'number' ? options.family : 0;
    const literal = isIP(hostname);
    if (literal !== 0) {
      if (isBlockedAddress(hostname)) {
        fail(all, callback);
        return;
      }
      deliver([{ address: hostname, family: literal }], all, callback);
      return;
    }
    resolve(hostname, { family }).then(
      (addresses) => {
        if (addresses.length === 0 || addresses.some((a) => isBlockedAddress(a.address))) {
          fail(all, callback);
          return;
        }
        deliver(addresses, all, callback);
      },
      () => fail(all, callback),
    );
  };
}
