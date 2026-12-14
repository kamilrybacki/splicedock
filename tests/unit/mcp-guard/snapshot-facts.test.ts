import { describe, expect, it } from 'vitest';

import { indicatorEvidenceToken } from '../../../src/services/mcp-guard/snapshot-facts.js';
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
