import { afterAll, beforeAll, describe } from 'vitest';
import { PgDb } from '../../../src/services/database/adapters/postgres/db.js';
import { migratePostgres } from '../../../src/services/database/adapters/postgres/schema.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';
import { registerSeqCases } from './store-seq-cases.js';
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

  registerSeqCases(() => repo);
});
