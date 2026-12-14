import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgDb } from '../../../src/services/database/adapters/postgres/db.js';
import { createDockwatchStore } from '../../../src/services/database/adapters/dockwatch-store.js';
import { createIsolatedSchema, PG_SKIP_REASON, TEST_PG_DSN, type IsolatedSchema } from '../../helpers/pg-test.js';

describe.skipIf(!TEST_PG_DSN)(`dockwatch store (postgres) ${TEST_PG_DSN ? '' : PG_SKIP_REASON}`, () => {
  let schema: IsolatedSchema;
  let a: PgDb;
  let b: PgDb;
  beforeAll(async () => {
    schema = await createIsolatedSchema(TEST_PG_DSN as string);
    a = new PgDb(schema.dsn);
    b = new PgDb(schema.dsn);
    await a.exec('SELECT 1');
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
