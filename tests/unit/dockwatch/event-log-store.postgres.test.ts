import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgDb } from '../../../src/services/database/adapters/postgres/db.js';
import { migratePostgres } from '../../../src/services/database/adapters/postgres/schema.js';
import { createDockwatchStore } from '../../../src/services/database/adapters/dockwatch-store.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import { createIsolatedSchema, PG_SKIP_REASON, TEST_PG_DSN, type IsolatedSchema } from '../../helpers/pg-test.js';

describe.skipIf(!TEST_PG_DSN)(TEST_PG_DSN ? 'event log queries (Postgres)' : `event log queries (Postgres) [skipped: ${PG_SKIP_REASON}]`, () => {
  let schema: IsolatedSchema;
  let db: PgDb;
  beforeAll(async () => {
    schema = await createIsolatedSchema(TEST_PG_DSN as string);
    db = new PgDb(schema.dsn);
    await migratePostgres(db);
  });
  afterAll(async () => {
    await db.close();
    await schema.drop();
  });

  it('listRecentRuns returns numbers (not BIGINT strings), newest first, honouring the limit', async () => {
    const repo = createDockwatchStore(db);
    const base = { source: 'urlhaus:hosts', urlTemplate: 'https://example.test/feed' };
    await repo.startRun({ ...base, id: 'r1', startedAt: 1_700_000_000_000 });
    await repo.finishRun('r1', 'ok', 'published rev 1', 1_700_000_005_000);
    await repo.startRun({ ...base, id: 'r2', startedAt: 1_700_000_100_000 });
    const rows = await repo.listRecentRuns(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'r2', startedAt: 1_700_000_100_000, finishedAt: null });
    const both = await repo.listRecentRuns(10);
    expect(both.map((r) => r.id)).toEqual(['r2', 'r1']);
    expect(both[1]).toMatchObject({ status: 'ok', startedAt: 1_700_000_000_000, finishedAt: 1_700_000_005_000 });
    expect(typeof both[1]?.startedAt).toBe('number');
  });

  it('listRecentAssessments returns numbers, newest first', async () => {
    const repo = createMcpGuardStore(db);
    const row = (id: string, createdAt: number) => ({ id, subjectKey: 'mcp_proxy:vault', subjectDigest: 'd', generation: 1, verdict: 'hold', action: 'hold', findingsJson: '{}', createdAt });
    await repo.insertAssessment(row('a1', 1_700_000_000_000));
    await repo.insertAssessment(row('a2', 1_700_000_200_000));
    const rows = await repo.listRecentAssessments(10);
    expect(rows.map((r) => r.id)).toEqual(['a2', 'a1']);
    expect(rows[0]).toMatchObject({ createdAt: 1_700_000_200_000, generation: 1 });
    expect(typeof rows[0]?.createdAt).toBe('number');
    expect(await repo.listRecentAssessments(1)).toHaveLength(1);
  });

  it('publishSnapshot bulk-inserts a large feed with duplicates', { timeout: 120_000 }, async () => {
    const repo = createDockwatchStore(db);
    await repo.acquireLease('bulk', 'a', 60_000, 0);
    const n = Number(process.env['DW_BULK_N'] ?? 20_000);
    const indicators = Array.from({ length: n }, (_, i) => ({ kind: 'host', value: `h${i}.example`, severity: 'high' }));
    const started = Date.now();
    const snap = await repo.publishSnapshot({ source: 'bulk', holder: 'a', runId: 'rb', now: 10, indicators: [...indicators, ...indicators.slice(0, 500)], assertions: [] }, 60_000);
    const took = Date.now() - started;
    expect(snap?.revision).toBe(1);
    expect(await repo.listIndicators('bulk', 1)).toHaveLength(n);
    // Wall-clock is machine-dependent; the old row-by-row path took minutes at 394k rows, the bulk path ~20 s.
    expect(took).toBeLessThan(120_000);
  });
});
