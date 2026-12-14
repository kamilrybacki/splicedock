import { describe, expect, it } from 'vitest';
import { createChangeReplayer } from '../../../src/services/dockwatch/replay.js';
import { parseInvalidation } from '../../../src/services/database/adapters/invalidation/bus.js';
import type { ChangeRow, DockwatchRepository } from '../../../src/contracts/outbound/dockwatch.js';

const fakeRepo = (changes: ChangeRow[], fail = { on: false }): Pick<DockwatchRepository, 'changesSince'> => ({
  async changesSince(_s, after, limit) {
    if (fail.on) throw new Error('db down');
    return changes.filter((c) => c.revision > after).slice(0, limit);
  },
});
const ch = (revision: number): ChangeRow => ({ source: 'osv', revision, kind: 'snapshot', createdAt: revision });

describe('bus kinds', () => {
  it('accepts mcp_guard and dockwatch, still rejects others', () => {
    expect(parseInvalidation(JSON.stringify({ kind: 'mcp_guard', origin: 'r' }))?.kind).toBe('mcp_guard');
    expect(parseInvalidation(JSON.stringify({ kind: 'dockwatch', origin: 'r' }))?.kind).toBe('dockwatch');
    expect(parseInvalidation(JSON.stringify({ kind: 'guard', origin: 'r' }))).toBeNull();
  });
});

describe('change replayer', () => {
  it('starts not-ready and withholds until the first full catch-up', async () => {
    const r = createChangeReplayer({ repo: fakeRepo([ch(1), ch(2)]), source: 'osv', apply: async () => {}, batch: 1 });
    expect(r.ready()).toBe(false);
    await r.catchUp();
    expect(r.ready()).toBe(true);
    expect(r.checkpoint()).toBe(2);
  });

  it('applies each revision once, in order, across repeated wake-ups', async () => {
    const seen: number[] = [];
    const r = createChangeReplayer({ repo: fakeRepo([ch(1), ch(2), ch(3)]), source: 'osv', apply: async (c) => { seen.push(c.revision); } });
    await Promise.all([r.wake(), r.wake(), r.catchUp()]);
    await r.wake();
    expect(seen).toEqual([1, 2, 3]);
  });

  it('recovers a dropped notification by polling', async () => {
    const changes = [ch(1)];
    const seen: number[] = [];
    const r = createChangeReplayer({ repo: fakeRepo(changes), source: 'osv', apply: async (c) => { seen.push(c.revision); } });
    await r.catchUp();
    changes.push(ch(2)); // published, NOTIFY lost
    await r.catchUp();
    expect(seen).toEqual([1, 2]);
  });

  it('a failing apply stops at that revision, goes not-ready and retries it', async () => {
    let boom = true;
    const seen: number[] = [];
    const r = createChangeReplayer({
      repo: fakeRepo([ch(1), ch(2)]), source: 'osv',
      apply: async (c) => { if (c.revision === 2 && boom) throw new Error('x'); seen.push(c.revision); },
    });
    await expect(r.catchUp()).rejects.toThrow('x');
    expect(r.ready()).toBe(false);
    expect(r.checkpoint()).toBe(1);
    boom = false;
    await r.catchUp();
    expect(seen).toEqual([1, 2]);
    expect(r.ready()).toBe(true);
  });

  it('a repo outage makes a ready replayer withhold again', async () => {
    const fail = { on: false };
    const r = createChangeReplayer({ repo: fakeRepo([ch(1)], fail), source: 'osv', apply: async () => {} });
    await r.catchUp();
    fail.on = true;
    await expect(r.catchUp()).rejects.toThrow('db down');
    expect(r.ready()).toBe(false);
  });

  it('restart with empty state replays from the persisted checkpoint', async () => {
    const seen: number[] = [];
    const r = createChangeReplayer({ repo: fakeRepo([ch(1), ch(2), ch(3)]), source: 'osv', from: 1, apply: async (c) => { seen.push(c.revision); } });
    await r.catchUp();
    expect(seen).toEqual([2, 3]);
  });
});
