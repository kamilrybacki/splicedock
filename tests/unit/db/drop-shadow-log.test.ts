import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { PG_SCHEMA } from '../../../src/services/database/adapters/postgres/schema.js';

describe('removed System 1 shadow log', () => {
  it('SQLite migration drops an existing s1_shadow_log table', async () => {
    const raw = new Database(':memory:');
    raw.exec('CREATE TABLE s1_shadow_log (id INTEGER PRIMARY KEY, ts INTEGER)');
    await migrateSqlite(sqliteDb(raw));
    const row = raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='s1_shadow_log'").get();
    expect(row).toBeUndefined();
    raw.close();
  });

  it('Postgres schema drops s1_shadow_log', () => {
    expect(PG_SCHEMA).toContain('DROP TABLE IF EXISTS s1_shadow_log;');
  });
});
