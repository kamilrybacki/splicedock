import { describe, expect, it } from 'vitest';

import { changedEvidenceSources, indicatorEvidenceToken, staleSnapshotSources } from '../../../src/services/mcp-guard/snapshot-facts.js';
describe('indicatorEvidenceToken', () => {
  const repo = (rows: Record<string, number | null>) => ({
    currentSnapshot: async (s: string) => (rows[s] == null ? null : { source: s, revision: rows[s] as number, runId: 'r', publishedAt: 1 }),
  });
  it('names every source revision in a stable order', async () => {
    expect(await indicatorEvidenceToken(repo({ b: 2, a: 7 }), ['b', 'a'])).toBe('a@7,b@2');
  });
  it('is null when a source is missing, none are configured, or the store throws', async () => {
    expect(await indicatorEvidenceToken(repo({ a: 1 }), ['a', 'b'])).toBeNull();
    expect(await indicatorEvidenceToken(repo({}), [])).toBeNull();
    expect(await indicatorEvidenceToken({ currentSnapshot: async () => { throw new Error('x'); } }, ['a'])).toBeNull();
  });
});

describe('staleSnapshotSources', () => {
  const repo = (rows: Record<string, number>) => ({
    currentSnapshot: async (s: string) => (rows[s] === undefined ? null : { source: s, revision: 1, runId: 'r', publishedAt: rows[s] as number }),
  });
  it('lists missing and aged sources, keeping fresh ones out', async () => {
    expect(await staleSnapshotSources(repo({ fresh: 950, old: 100 }), ['fresh', 'old', 'gone'], 100, 1000)).toEqual(['old', 'gone']);
  });
  it('treats every source as stale when the store throws', async () => {
    expect(await staleSnapshotSources({ currentSnapshot: async () => { throw new Error('x'); } }, ['a', 'b'], 100, 1000)).toEqual(['a', 'b']);
  });
});

describe('changedEvidenceSources', () => {
  it('names sources whose revision changed, appeared or vanished', () => {
    expect(changedEvidenceSources('a@1,b@2,c@3', 'a@1,b@5,d@1')).toEqual(['b', 'c', 'd']);
    expect(changedEvidenceSources('a@1', 'a@1')).toEqual([]);
  });
  it('reads custom sources, which follow a semicolon and carry their mode', () => {
    expect(changedEvidenceSources('a@1;custom:x@2:audit', 'a@1;custom:x@2:block')).toEqual(['custom:x']);
    expect(changedEvidenceSources('a@1;custom:x@2:audit', 'a@2;custom:x@2:audit')).toEqual(['a']);
  });
  it('counts every current source as changed for an unbound admission', () => {
    expect(changedEvidenceSources(null, 'b@1,a@2')).toEqual(['a', 'b']);
    expect(changedEvidenceSources('a@1', null)).toEqual(['a']);
  });
});
