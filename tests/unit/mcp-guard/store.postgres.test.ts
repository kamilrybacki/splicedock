import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgDb } from '../../../src/services/database/adapters/postgres/db.js';
import { migratePostgres } from '../../../src/services/database/adapters/postgres/schema.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';
import { createIsolatedSchema, PG_SKIP_REASON, TEST_PG_DSN, type IsolatedSchema } from '../../helpers/pg-test.js';

describe.skipIf(!TEST_PG_DSN)(TEST_PG_DSN ? 'mcp guard store (Postgres)' : `mcp guard store (Postgres) [skipped: ${PG_SKIP_REASON}]`, () => {
  let schema: IsolatedSchema;
  let db: PgDb;
  let repo: McpGuardRepository;
  beforeAll(async () => {
    schema = await createIsolatedSchema(TEST_PG_DSN as string);
    db = new PgDb(schema.dsn);
    await migratePostgres(db);
    repo = createMcpGuardStore(db);
  });
  afterAll(async () => {
    await db.close();
    await schema.drop();
  });

  it('revokeIfCurrent is a no-op unless digest, generation and bound evidence all still match', async () => {
    const g = await repo.advanceGeneration('s', 'd1', 1);
    await repo.admitIfCurrent('s', 'd1', g.generation, 'a1', 2, 'src:1');
    expect(await repo.revokeIfCurrent('s', 'd1', g.generation, 'src:0', 3)).toBe(false);
    expect(await repo.revokeIfCurrent('s', 'd1', g.generation, null, 3)).toBe(false);
    expect(await repo.revokeIfCurrent('s', 'd2', g.generation, 'src:1', 3)).toBe(false);
    expect(await repo.revokeIfCurrent('s', 'd1', g.generation + 1, 'src:1', 3)).toBe(false);
    expect(await repo.isAdmitted('s', 'd1')).toBe(true);
    expect(await repo.revokeIfCurrent('s', 'd1', g.generation, 'src:1', 4)).toBe(true);
    expect(await repo.isAdmitted('s', 'd1')).toBe(false);
    const g2 = await repo.advanceGeneration('t', 'd1', 1);
    await repo.admitIfCurrent('t', 'd1', g2.generation, 'a2', 2, null);
    expect(await repo.revokeIfCurrent('t', 'd1', g2.generation, null, 3)).toBe(true);
  });
});
