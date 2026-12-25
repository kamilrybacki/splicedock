import { expect, it } from 'vitest';
import type { SqlDb } from '../../../src/contracts/outbound/sql/database.js';
import { createDockwatchStore } from '../../../src/services/database/adapters/dockwatch-store.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';

const DAY = 24 * 3_600_000;

/**
 * Rows that nobody reads any more are deleted, so the database does not grow for ever. Shared by the
 * sqlite and the Postgres suites. Each suite brings an empty schema, because the cleanup covers all sources.
 */
export function registerOldRowsCases(getDb: () => SqlDb): void {
  const count = async (sql: string, ...params: unknown[]): Promise<number> =>
    Number(((await getDb().prepare(sql).get(...params)) as { n: number | string }).n);
  const publish = async (source: string, copies: number, entries: number): Promise<void> => {
    const repo = createDockwatchStore(getDb());
    await repo.acquireLease(source, 'a', DAY, 0);
    for (let i = 1; i <= copies; i++) {
      await repo.publishSnapshot({
        source, holder: 'a', runId: `${source}-${i}`, now: i,
        indicators: Array.from({ length: entries }, (_, k) => ({ kind: 'host', value: `h${k}.example`, severity: 'high' })),
        assertions: [{ advisoryId: 'MAL-1', packageKey: 'npm:evil', withdrawn: false }],
      }, DAY);
    }
  };
  const revisions = async (source: string): Promise<number[]> =>
    ((await getDb().prepare('SELECT revision FROM dockwatch_snapshots WHERE source = ? ORDER BY revision').all(source)) as { revision: number | string }[])
      .map((r) => Number(r.revision));

  it('keeps the newest copies of every list and deletes the entries of the others', async () => {
    const repo = createDockwatchStore(getDb());
    await publish('custom:gone', 4, 2); // no feed publishes this one any more
    await publish('certpl:domains', 5, 3);
    await publish('custom:once', 1, 1);
    expect(await repo.pruneSnapshots(2)).toBe(5);
    expect(await revisions('custom:gone')).toEqual([3, 4]);
    expect(await revisions('certpl:domains')).toEqual([4, 5]);
    expect(await revisions('custom:once')).toEqual([1]);
    expect(await count('SELECT count(*) AS n FROM dockwatch_indicators')).toBe(2 * 2 + 2 * 3 + 1);
    expect(await count('SELECT count(*) AS n FROM dockwatch_assertions')).toBe(5);
    expect(await repo.listIndicators('certpl:domains', 5)).toHaveLength(3);
    expect((await repo.currentSnapshot('certpl:domains'))?.revision).toBe(5);
    expect(await repo.changesSince('certpl:domains', 0, 10)).toHaveLength(5); // the log of changes stays
    expect(await repo.pruneSnapshots(2)).toBe(0);
  });

  it('deletes a copy with more entries than one step takes', async () => {
    const repo = createDockwatchStore(getDb());
    await publish('custom:large', 2, 10_000);
    expect(await repo.pruneSnapshots(1)).toBeGreaterThanOrEqual(1);
    expect(await count('SELECT count(*) AS n FROM dockwatch_indicators WHERE source = ? AND revision = 1', 'custom:large')).toBe(0);
    expect(await count('SELECT count(*) AS n FROM dockwatch_indicators WHERE source = ? AND revision = 2', 'custom:large')).toBe(10_000);
    expect(await revisions('custom:large')).toEqual([2]);
  });

  it('finishes a cleanup that was cut short', async () => {
    const repo = createDockwatchStore(getDb());
    await publish('custom:cut', 2, 3);
    await getDb().prepare('DELETE FROM dockwatch_indicators WHERE source = ? AND revision = 1 AND value = ?').run('custom:cut', 'h0.example');
    await repo.pruneSnapshots(1);
    expect(await revisions('custom:cut')).toEqual([2]);
    expect(await count('SELECT count(*) AS n FROM dockwatch_indicators WHERE source = ? AND revision = 1', 'custom:cut')).toBe(0);
  });

  it('takes a limited number of copies at a time', async () => {
    const repo = createDockwatchStore(getDb());
    await publish('custom:many', 111, 1);
    expect(await repo.pruneSnapshots(1)).toBe(100);
    expect(await repo.pruneSnapshots(1)).toBe(10);
    expect(await revisions('custom:many')).toEqual([111]);
  });

  it('deletes the results of feed runs after 30 days', async () => {
    const repo = createDockwatchStore(getDb());
    const now = 100 * DAY;
    const run = (id: string, startedAt: number) => repo.startRun({ id, source: 'urlhaus:hosts', startedAt, urlTemplate: 'u' });
    await run('old', now - 30 * DAY - 1);
    await run('recent', now - 30 * DAY);
    await run('new', now);
    expect((await repo.listRecentRuns(10)).map((r) => r.id)).toEqual(['new', 'recent']);
  });

  it('deletes assessments after 30 days, a few with each new one', async () => {
    const guard = createMcpGuardStore(getDb());
    const now = 100 * DAY;
    const add = (id: string, createdAt: number) => guard.insertAssessment({
      id, subjectKey: 's', subjectDigest: 'd', generation: 1, verdict: 'safe', action: 'admit', findingsJson: '{}', createdAt,
    });
    for (let i = 0; i < 250; i++) await add(`old-${i}`, i); // a history from before old rows were deleted
    await add('recent', now - 30 * DAY);
    const left = (): Promise<number> => count("SELECT count(*) AS n FROM mcp_assessments WHERE id LIKE 'old-%'");
    expect(await left()).toBe(50);
    await add('new', now);
    expect(await left()).toBe(0);
    expect((await guard.listRecentAssessments(10)).map((a) => a.id)).toEqual(['new', 'recent']);
  });
}
