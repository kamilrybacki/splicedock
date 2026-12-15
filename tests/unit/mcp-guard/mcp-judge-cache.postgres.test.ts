import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgDb } from '../../../src/services/database/adapters/postgres/db.js';
import { createMcpJudgeCache } from '../../../src/services/database/adapters/mcp-judge-cache.js';
import { createIsolatedSchema, PG_SKIP_REASON, TEST_PG_DSN, type IsolatedSchema } from '../../helpers/pg-test.js';

describe.skipIf(!TEST_PG_DSN)(TEST_PG_DSN ? 'MCP judge cache (Postgres)' : PG_SKIP_REASON, () => {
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

  it('shares one lease and verdict, and rejects completion by an expired holder after takeover', async () => {
    const caches = [createMcpJudgeCache(a), createMcpJudgeCache(b)];
    const claimed = await Promise.all(caches.map((cache, i) => cache.claim('test', `replica-${i}`, 10, 50)));
    expect(claimed.filter(Boolean)).toHaveLength(1);
    const winner = claimed.indexOf(true);
    const loser = 1 - winner;
    expect(await caches[loser].read('test', 20)).toEqual({ value: null });
    expect(await caches[loser].claim('test', 'new-owner', 60, 100)).toBe(true);
    expect(await caches[winner].complete('test', `replica-${winner}`, 'stale', 200)).toBe(false);
    expect(await caches[loser].complete('test', 'new-owner', 'verdict', 200)).toBe(true);
    expect(await caches[winner].read('test', 90)).toEqual({ value: 'verdict' });
    expect(await caches[winner].read('test', 200)).toBeUndefined();
  });
});
