import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe } from 'vitest';
import type { OutsideTextRepository } from '../../../src/contracts/outbound/outside-text.js';
import { createOutsideTextStore } from '../../../src/services/database/adapters/outside-text-store.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { sqliteDb } from '../../helpers/sqlite.js';
import { registerOutsideTextCases } from './outside-text-cases.js';

describe('store of what happens after text from outside (sqlite)', () => {
  const raw = new Database(':memory:');
  let repo: OutsideTextRepository;
  beforeAll(async () => {
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createOutsideTextStore(db);
  });
  afterAll(() => { raw.close(); });
  registerOutsideTextCases(() => repo);
});
