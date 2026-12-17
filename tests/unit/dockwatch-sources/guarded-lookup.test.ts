import type { LookupAddress, LookupOptions } from 'node:dns';
import { describe, expect, it, vi } from 'vitest';
import { createGuardedLookup, type Resolver } from '../../../src/services/dockwatch-sources/adapters/guarded-lookup.js';

type Callback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;
type Lookup = (host: string, options: LookupOptions, callback: Callback) => void;

interface Result {
  readonly err: Error | null;
  readonly address?: string | LookupAddress[];
  readonly family?: number;
}

const addr = (address: string, family: number): LookupAddress => ({ address, family });

function run(lookup: Lookup, host: string, options: LookupOptions = {}): Promise<Result> {
  return new Promise((resolve) => {
    lookup(host, options, (err, address, family) => resolve({ err, address, family }));
  });
}

const resolverReturning = (...addresses: LookupAddress[]): Resolver => vi.fn(async () => addresses);

describe('createGuardedLookup', () => {
  it('rejects when any resolved address is blocked', async () => {
    const lookup = createGuardedLookup(resolverReturning(addr('8.8.8.8', 4), addr('10.0.0.1', 4)));
    const r = await run(lookup, 'example.com', { all: true });
    expect(r.err?.message).toBe('blocked address');
  });

  it('returns every validated address with all=true', async () => {
    const lookup = createGuardedLookup(resolverReturning(addr('8.8.8.8', 4), addr('1.1.1.1', 4)));
    const r = await run(lookup, 'example.com', { all: true });
    expect(r.err).toBeNull();
    expect(r.address).toEqual([addr('8.8.8.8', 4), addr('1.1.1.1', 4)]);
    expect(r.family).toBeUndefined();
  });

  it('returns a single address and family with all=false', async () => {
    const lookup = createGuardedLookup(resolverReturning(addr('8.8.8.8', 4)));
    const r = await run(lookup, 'example.com', { all: false });
    expect(r.err).toBeNull();
    expect(r.address).toBe('8.8.8.8');
    expect(r.family).toBe(4);
  });

  it('checks literal IPv4 without resolving and rejects a blocked one', async () => {
    const resolve = vi.fn<Resolver>(async () => [addr('8.8.8.8', 4)]);
    const lookup = createGuardedLookup(resolve);
    const blocked = await run(lookup, '127.0.0.1', { all: false });
    expect(blocked.err?.message).toBe('blocked address');
    const ok = await run(lookup, '1.1.1.1', { all: false });
    expect(ok.address).toBe('1.1.1.1');
    expect(ok.family).toBe(4);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('checks literal IPv6 and rejects a blocked one', async () => {
    const lookup = createGuardedLookup(resolverReturning());
    const r = await run(lookup, '::1', { all: true });
    expect(r.err?.message).toBe('blocked address');
  });

  it('fails closed when the resolver errors or returns nothing', async () => {
    const errored = createGuardedLookup(async () => {
      throw new Error('dns down');
    });
    expect((await run(errored, 'example.com')).err).toBeInstanceOf(Error);
    const empty = createGuardedLookup(resolverReturning());
    expect((await run(empty, 'example.com')).err).toBeInstanceOf(Error);
  });

  it('never leaks resolved addresses in the error message', async () => {
    const lookup = createGuardedLookup(resolverReturning(addr('10.1.2.3', 4)));
    const r = await run(lookup, 'secret.example', { all: true });
    expect(r.err?.message).toBe('blocked address');
  });
});
