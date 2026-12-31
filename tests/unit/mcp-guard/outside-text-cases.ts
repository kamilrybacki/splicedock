import { expect, it } from 'vitest';
import type { KnownServer, OutsideTextRepository } from '../../../src/contracts/outbound/outside-text.js';

/** What happens after text from outside. Shared by the sqlite and the Postgres suites. */
export function registerOutsideTextCases(getRepo: () => OutsideTextRepository): void {
  const server: KnownServer = {
    subjectKey: 'mcp_proxy:mail', subjectDigest: 'd1', address: 'mail:8000', outsideText: null, updatedAt: 5, updatedBy: null, revision: 0,
    tools: [{ name: 'send "all"', digest: 'a', changes: true, approved: false, chance: 0.98, says: 'reads' }, { name: '__proto__', digest: 'b', changes: false, approved: true }],
  };

  it('keeps the tools of a server, and never overwrites what somebody else has written meanwhile', async () => {
    const repo = getRepo();
    expect(await repo.server('mcp_proxy:mail')).toBeNull();
    expect(await repo.bringsOutsideText('mcp_proxy:mail')).toBeNull();
    expect(await repo.saveServer(server)).toBe(true);
    expect(await repo.server('mcp_proxy:mail')).toEqual({ ...server, revision: 1 });
    // Two that start from nothing, and two that start from the same.
    expect(await repo.saveServer({ ...server, subjectDigest: 'other' })).toBe(false);
    expect(await repo.saveServer({ ...server, revision: 1, outsideText: false, updatedAt: 6, updatedBy: 'op' })).toBe(true);
    expect(await repo.saveServer({ ...server, revision: 1, outsideText: true })).toBe(false);
    expect(await repo.server('mcp_proxy:mail')).toEqual({ ...server, revision: 2, outsideText: false, updatedAt: 6, updatedBy: 'op' });
    expect(await repo.bringsOutsideText('mcp_proxy:mail')).toBe(false);
    expect(await repo.saveServer({ ...server, subjectKey: 'mcp_proxy:a', outsideText: true })).toBe(true);
    expect((await repo.servers()).map(one => [one.subjectKey, one.outsideText])).toEqual([['mcp_proxy:a', true], ['mcp_proxy:mail', false]]);
  });

  it('marks a caller until the hour is over, with the last source, whatever order the results come in', async () => {
    const [repo, caller] = [getRepo(), { profile: 'p', agent: '', tokenId: 't' }];
    expect(await repo.marked(caller, 0)).toBeNull();
    await repo.mark(caller, { source: 'mail', expiresAt: 100 });
    await repo.mark(caller, { source: 'web', expiresAt: 200 });
    await repo.mark(caller, { source: 'mail', expiresAt: 150 });
    expect(await repo.marked(caller, 199)).toEqual({ source: 'web', expiresAt: 200 });
    expect(await repo.marked(caller, 200)).toBeNull();
    for (const other of [{ ...caller, profile: 'q' }, { ...caller, agent: 'a' }, { ...caller, tokenId: 'u' }]) expect(await repo.marked(other, 0)).toBeNull();
  });

  it('counts calls by day, source, tool and kind, and forgets the old ones', async () => {
    const [repo, call] = [getRepo(), { day: 100, source: 'mail', tool: 'files__write', kind: 'counted' as const }];
    await Promise.all([repo.count(call, 10), repo.count(call, 10), repo.count({ ...call, kind: 'script' }, 10)]);
    await repo.count({ ...call, day: 101 }, 11);
    expect(await repo.counts(100)).toEqual([{ ...call, day: 101, calls: 1 }, { ...call, calls: 2 }, { ...call, kind: 'script', calls: 1 }]);
    expect(await repo.counts(101)).toHaveLength(1);
    await repo.count({ ...call, day: 190 }, 101);
    expect((await repo.counts(0)).map(({ day }) => day)).toEqual([190, 101]);
  });
}
