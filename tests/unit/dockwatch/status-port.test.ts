import { describe, expect, it } from 'vitest';
import { buildDockwatchStatusPort } from '../../../src/dockwatch-feeds.js';

type Repo = Parameters<typeof buildDockwatchStatusPort>[0];

const failing = (bad: string): Repo => ({
  currentSnapshot: async (source: string) => {
    if (source === bad) throw new Error('db down');
    return null;
  },
  listIndicators: async () => [],
  findIndicators: async () => [],
}) as unknown as Repo;

describe('buildDockwatchStatusPort', () => {
  it('reports a source whose snapshot read throws as stale instead of rejecting', async () => {
    const port = buildDockwatchStatusPort(failing('a'), ['a', 'b'], 1000);
    const rows = await port.sources();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ source: 'a', revision: null, publishedAt: null, fresh: false, indicatorCounts: {} });
    expect(rows[1]?.source).toBe('b');
    expect(rows[1]?.fresh).toBe(false);
  });
});
