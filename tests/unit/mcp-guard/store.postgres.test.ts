// Two "replicas" (separate pools) racing admission against a revoking bump.
// Invariant: after the dust settles the subject is never admitted at a stale generation.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgDb } from '../../../src/services/database/adapters/postgres/db.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import { createIsolatedSchema, PG_SKIP_REASON, TEST_PG_DSN, type IsolatedSchema } from '../../helpers/pg-test.js';

describe.skipIf(!TEST_PG_DSN)(`mcp guard store (postgres) ${TEST_PG_DSN ? '' : PG_SKIP_REASON}`, () => {
  let schema: IsolatedSchema;
  let a: PgDb;
  let b: PgDb;
  beforeAll(async () => {
    schema = await createIsolatedSchema(TEST_PG_DSN as string);
    a = new PgDb(schema.dsn);
    b = new PgDb(schema.dsn);
    await a.ensureSchema(); // PgDb migrates lazily on first use
  });
  afterAll(async () => {
    await a?.close();
    await b?.close();
    await schema?.drop();
  });

  it('never leaves a stale admission when admit races a revoking bump', async () => {
    const ra = createMcpGuardStore(a);
    const rb = createMcpGuardStore(b);
    for (let i = 0; i < 25; i++) {
      const key = `s${i}`;
      const g = await ra.advanceGeneration(key, 'd1', 1);
      const [, bumped] = await Promise.all([
        ra.admitIfCurrent(key, 'd1', g.generation, `a${i}`, 2),
        rb.advanceGeneration(key, 'd2', 3),
      ]);
      expect(bumped.generation).toBe(2);
      expect(await ra.isAdmitted(key, 'd1')).toBe(false);
      expect(await ra.isAdmitted(key, 'd2')).toBe(false);
    }
  });

  it('decides a review once under concurrent decisions', async () => {
    const ra = createMcpGuardStore(a);
    const rb = createMcpGuardStore(b);
    await ra.advanceGeneration('s', 'd', 1);
    await ra.openReview('s', 'd', 'f', 1);
    const wins = await Promise.all([
      ra.decideReview('s', 'd', 'f', 'approved', 'x', 2),
      rb.decideReview('s', 'd', 'f', 'rejected', 'y', 2),
    ]);
    expect(wins.filter(Boolean)).toHaveLength(1);
  });
});
