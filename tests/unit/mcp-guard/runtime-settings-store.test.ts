import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createRuntimeSettingsStore } from '../../../src/services/database/adapters/runtime-settings-store.js';

describe('runtime settings store (sqlite)', () => {
  let raw: Database.Database;
  beforeEach(async () => { raw = new Database(':memory:'); const db = sqliteDb(raw); await migrateSqlite(db); });
  afterEach(() => raw.close());
  const repo = () => createRuntimeSettingsStore(sqliteDb(raw));

  it('returns null for an unset key', async () => { expect(await repo().get('k')).toBeNull(); });
  it('upserts: second write replaces value, actor and time', async () => {
    const r = repo();
    await r.set('k', 'off', 'alice', 10);
    await r.set('k', 'on', 'bob', 20);
    expect(await r.get('k')).toEqual({ key: 'k', value: 'on', updatedAt: 20, updatedBy: 'bob' });
  });
  it('keeps keys independent and migration is idempotent', async () => {
    const r = repo();
    await r.set('a', 'on', 'x', 1);
    await r.set('b', 'off', 'y', 2);
    await migrateSqlite(sqliteDb(raw));
    expect((await r.get('a'))?.value).toBe('on');
    expect((await r.get('b'))?.value).toBe('off');
  });
});

describe('runtime settings store delete (sqlite)', () => {
  it('removes one key only and is a no-op for a missing key', async () => {
    const raw = new Database(':memory:'); const db = sqliteDb(raw); await migrateSqlite(db);
    const r = createRuntimeSettingsStore(sqliteDb(raw));
    await r.set('a', '1', 'x', 1); await r.set('b', '2', 'x', 1);
    await r.delete('a'); await r.delete('missing');
    expect(await r.get('a')).toBeNull();
    expect((await r.get('b'))?.value).toBe('2');
    raw.close();
  });
});
