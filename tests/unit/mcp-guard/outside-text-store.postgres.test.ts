import { afterAll, beforeAll, describe } from 'vitest';
import type { OutsideTextRepository } from '../../../src/contracts/outbound/outside-text.js';
import { createOutsideTextStore } from '../../../src/services/database/adapters/outside-text-store.js';
import { PgDb } from '../../../src/services/database/adapters/postgres/db.js';
import { migratePostgres } from '../../../src/services/database/adapters/postgres/schema.js';
import { createIsolatedSchema, PG_SKIP_REASON, TEST_PG_DSN, type IsolatedSchema } from '../../helpers/pg-test.js';
import { registerOutsideTextCases } from './outside-text-cases.js';

describe.skipIf(!TEST_PG_DSN)(TEST_PG_DSN ? 'store of what happens after text from outside (Postgres)' : `store of what happens after text from outside (Postgres) [skipped: ${PG_SKIP_REASON}]`, () => {
  let schema: IsolatedSchema;
  let db: PgDb;
  let repo: OutsideTextRepository;
  beforeAll(async () => {
    schema = await createIsolatedSchema(TEST_PG_DSN as string);
    db = new PgDb(schema.dsn);
    await migratePostgres(db);
    await migratePostgres(db); // a second start changes nothing
    repo = createOutsideTextStore(db);
  });
  afterAll(async () => {
    await db.close();
    await schema.drop();
  });
  registerOutsideTextCases(() => repo);
});
