import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgDb } from '../../../src/services/database/adapters/postgres/db.js';
import { migratePostgres } from '../../../src/services/database/adapters/postgres/schema.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';
import { registerApprovedCases } from './store-approved-cases.js';
import { registerSeqCases } from './store-seq-cases.js';
import { createIsolatedSchema, holdRowLocks, untilLockWaiters, PG_SKIP_REASON, TEST_PG_DSN, type IsolatedSchema } from '../../helpers/pg-test.js';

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
  registerApprovedCases(() => repo, () => db);

  it('serializes review writers per subject on the generation row, so a stale pending review cannot commit after a newer one superseded it', async () => {
    const older = await repo.advanceGeneration('pg-lock', 'd', 1);
    const newer = await repo.advanceGeneration('pg-lock', 'd', 2);
    // An in-flight writer for this subject holds the generation row.
    const holder = holdRowLocks(db, "SELECT 1 FROM mcp_generations WHERE subject_key = 'pg-lock' FOR UPDATE");
    await holder.held;
    const racing = repo.openReviewIfLatest('pg-lock', 'd', 'f-new', 3, undefined, newer.assessmentSeq);
    await untilLockWaiters(db, 1); // the writer queues behind the lock instead of racing past it
    await holder.release();
    expect((await racing)?.status).toBe('pending');
    expect(await repo.openReviewIfLatest('pg-lock', 'd', 'f-old', 4, undefined, older.assessmentSeq)).toBeNull();
  });
});
