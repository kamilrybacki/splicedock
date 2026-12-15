// Host-side fetch for custom Dockwatch sources. It is the only code that touches a
// user-supplied URL, so every rule from ADR 0018's "Fetching" section lives here:
// https only, no redirects, a byte cap, a timeout, a guarded DNS lookup and a
// secret that never reaches an error message.

import type { IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { FeedNotConfiguredError, RateLimitedError } from '../../../contracts/outbound/dockwatch/provider.js';
import { isValidSecret } from '../../../common/secret-limits.js';
import { redactSecrets } from '../../dockwatch/redact.js';
import { isBlockedAddress } from './address-guard.js';
import { createGuardedLookup, type GuardedLookup } from './guarded-lookup.js';

export interface FetchTextSpec {
  readonly url: string;
  readonly secretRef?: string;
  readonly secretHeader?: string;
  readonly timeoutMs: number;
  readonly maxBytes: number;
}

export interface GuardedFetchTextDeps {
  readonly resolveSecret: (ref: string) => Promise<string | undefined>;
  readonly lookup?: GuardedLookup;
  readonly request?: typeof httpsRequest;
}

export type GuardedFetchText = (spec: FetchTextSpec, signal?: AbortSignal) => Promise<string>;

interface RequestParams {
  readonly request: typeof httpsRequest;
  readonly url: URL;
  readonly headers: Record<string, string>;
  readonly lookup: GuardedLookup;
  readonly timeoutMs: number;
  readonly maxBytes: number;
  readonly signal?: AbortSignal;
}

const MAX_RETRY_AFTER_MS = 3_600_000;
const DEFAULT_RETRY_AFTER_MS = 60_000;

function retryAfterMs(header: string | string[] | undefined): number {
  const raw = Array.isArray(header) ? header[0] : header;
  const seconds = raw === undefined ? Number.NaN : Number(raw);
  const millis = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULT_RETRY_AFTER_MS;
  return Math.min(millis, MAX_RETRY_AFTER_MS);
}

function parseHttpsUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('invalid url');
  }
  if (url.protocol !== 'https:') throw new Error('url must be https');
  if (url.username !== '' || url.password !== '') throw new Error('url must not contain userinfo');
  // Node skips the lookup hook for a literal IP host, so it is checked here instead.
  const bracketed = url.hostname.startsWith('[') && url.hostname.endsWith(']');
  const host = bracketed ? url.hostname.slice(1, -1) : url.hostname;
  if (isIP(host) !== 0 && isBlockedAddress(host)) throw new Error('blocked address');
  return url;
}

function hasScheme(secret: string): boolean {
  return /^[A-Za-z][A-Za-z0-9+.-]*\s+\S/.test(secret);
}

function buildHeaders(secret: string | undefined, secretHeader: string | undefined): Record<string, string> {
  const headers: Record<string, string> = { Accept: '*/*', 'User-Agent': 'splicedock-dockwatch' };
  if (secret !== undefined) {
    const header = secretHeader ?? 'Authorization';
    const bearer = header.toLowerCase() === 'authorization' && !hasScheme(secret);
    headers[header] = bearer ? `Bearer ${secret}` : secret;
  }
  return headers;
}

async function resolveUsableSecret(
  resolveSecret: (ref: string) => Promise<string | undefined>,
  ref: string,
): Promise<string> {
  const secret = await resolveSecret(ref);
  if (secret === undefined || !isValidSecret(secret)) throw new FeedNotConfiguredError('no-auth-key');
  return secret;
}

function readBody(res: IncomingMessage, maxBytes: number, done: (err: Error | null, body?: string) => void): void {
  const chunks: Buffer[] = [];
  let size = 0;
  let finished = false;
  const settle = (err: Error | null, body?: string): void => {
    if (finished) return;
    finished = true;
    done(err, body);
  };
  res.on('data', (chunk: Buffer) => {
    if (finished) return;
    size += chunk.length;
    if (size > maxBytes) {
      settle(new Error('response too large'));
      res.destroy();
      return;
    }
    chunks.push(chunk);
  });
  res.on('end', () => settle(null, Buffer.concat(chunks).toString('utf8')));
  res.on('error', (err: Error) => settle(err));
}

function requestText(p: RequestParams): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    function finish(err: Error | null, value?: string): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (p.signal !== undefined) p.signal.removeEventListener('abort', onAbort);
      if (err !== null) reject(err);
      else resolve(value ?? '');
    }
    function onAbort(): void {
      finish(new Error('aborted'));
      req.destroy();
    }
    const req = p.request(p.url, { method: 'GET', headers: p.headers, lookup: p.lookup, signal: p.signal }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.resume();
        finish(new Error('redirect refused'));
        return;
      }
      if (status === 429 || status === 503) {
        res.resume();
        finish(new RateLimitedError(retryAfterMs(res.headers['retry-after'])));
        return;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        finish(new Error(`http ${status}`));
        return;
      }
      readBody(res, p.maxBytes, (err, body) => {
        if (err !== null) {
          req.destroy();
          finish(err);
          return;
        }
        finish(null, body);
      });
    });
    req.on('error', (err: Error) => finish(err));
    const timer = setTimeout(() => {
      finish(new Error('timeout'));
      req.destroy();
    }, p.timeoutMs);
    if (p.signal !== undefined) {
      if (p.signal.aborted) onAbort();
      else p.signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function redactError(error: unknown, secret: string | undefined): Error {
  const message = error instanceof Error ? error.message : 'fetch failed';
  const clean = redactSecrets(message, secret === undefined ? [] : [secret]);
  if (clean === message && error instanceof Error) return error;
  return new Error(clean);
}

export function createGuardedFetchText(deps: GuardedFetchTextDeps): GuardedFetchText {
  const lookup = deps.lookup ?? createGuardedLookup();
  const request = deps.request ?? httpsRequest;
  return async (spec, signal) => {
    const url = parseHttpsUrl(spec.url);
    const secret =
      spec.secretRef === undefined ? undefined : await resolveUsableSecret(deps.resolveSecret, spec.secretRef);
    const headers = buildHeaders(secret, spec.secretHeader);
    try {
      return await requestText({
        request,
        url,
        headers,
        lookup,
        timeoutMs: spec.timeoutMs,
        maxBytes: spec.maxBytes,
        signal,
      });
    } catch (error) {
      throw redactError(error, secret);
    }
  };
}
