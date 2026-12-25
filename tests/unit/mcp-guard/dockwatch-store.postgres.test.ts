import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PgDb } from '../../../src/services/database/adapters/postgres/db.js';
import { createDockwatchStore } from '../../../src/services/database/adapters/dockwatch-store.js';
import { createIsolatedSchema, PG_SKIP_REASON, TEST_PG_DSN, type IsolatedSchema } from '../../helpers/pg-test.js';
import { registerOldRowsCases } from './old-rows-cases.js';

describe.skipIf(!TEST_PG_DSN)(`dockwatch store (postgres) ${TEST_PG_DSN ? '' : PG_SKIP_REASON}`, () => {
  let schema: IsolatedSchema;
  let a: PgDb;
  let b: PgDb;
  beforeAll(async () => {
    schema = await createIsolatedSchema(TEST_PG_DSN as string);
    a = new PgDb(schema.dsn);
    b = new PgDb(schema.dsn);
    await a.ensureSchema();
  });
  afterAll(async () => { await a?.close(); await b?.close(); await schema?.drop(); });

  it('exactly one replica wins a contended lease', async () => {
    const ra = createDockwatchStore(a);
    const rb = createDockwatchStore(b);
    const wins = await Promise.all([ra.acquireLease('osv', 'a', 1000, 0), rb.acquireLease('osv', 'b', 1000, 0)]);
    expect(wins.filter(Boolean)).toHaveLength(1);
  });

  it('serialises publishes into distinct revisions', async () => {
    const ra = createDockwatchStore(a);
    await ra.acquireLease('urlhaus', 'a', 1000, 0);
    const mk = (n: number) => ra.publishSnapshot({ source: 'urlhaus', holder: 'a', runId: `r${n}`, now: n, indicators: [], assertions: [] }, 1000);
    const results = await Promise.allSettled([mk(1), mk(2)]);
    const revs = results.flatMap((r) => (r.status === 'fulfilled' && r.value ? [r.value.revision] : []));
    expect(new Set(revs).size).toBe(revs.length);
  });
});

describe.skipIf(!TEST_PG_DSN)(`old rows (postgres) ${TEST_PG_DSN ? '' : PG_SKIP_REASON}`, () => {
  let schema: IsolatedSchema;
  let db: PgDb;
  let other: PgDb;
  beforeEach(async () => {
    schema = await createIsolatedSchema(TEST_PG_DSN as string);
    db = new PgDb(schema.dsn);
    other = new PgDb(schema.dsn);
    await db.ensureSchema();
  });
  afterEach(async () => { await db?.close(); await other?.close(); await schema?.drop(); });
  registerOldRowsCases(() => db);

  it('two replicas that clean up at once leave the newest copies and no entries of the others', async () => {
    const a = createDockwatchStore(db);
    await a.acquireLease('s', 'a', 1000, 0);
    for (let i = 1; i <= 12; i++) {
      await a.publishSnapshot({
        source: 's', holder: 'a', runId: `r${i}`, now: i, assertions: [],
        indicators: Array.from({ length: 50 }, (_, k) => ({ kind: 'host', value: `h${k}.example`, severity: 'high' })),
      }, 1000);
    }
    await Promise.all([a.pruneSnapshots(3), createDockwatchStore(other).pruneSnapshots(3)]);
    await a.pruneSnapshots(3); // the replica that lost the lock skipped its turn
    const left = (await db.prepare('SELECT revision, count(*)::int AS n FROM dockwatch_indicators GROUP BY revision ORDER BY revision').all()) as { revision: string; n: number }[];
    expect(left.map((r) => [Number(r.revision), r.n])).toEqual([[10, 50], [11, 50], [12, 50]]);
  });
});
