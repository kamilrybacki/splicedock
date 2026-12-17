import { beforeEach, describe, expect, it } from 'vitest';
import { MIN_SECRET_LEN } from '../../../src/common/secret-limits.js';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createRuntimeSettingsStore } from '../../../src/services/database/adapters/runtime-settings-store.js';
import { createSecretStore, URLHAUS_SECRET_KEY } from '../../../src/services/runtime-settings/secrets.js';
import type { RuntimeSettingsRepository } from '../../../src/contracts/outbound/runtime-settings.js';

const KEY = 'abuse-ch-key-AAAA1111';
const TOKEN = 'admin-token-one';

describe('secret store (urlhaus)', () => {
  let repo: RuntimeSettingsRepository;
  beforeEach(async () => {
    const db = sqliteDb(new Database(':memory:'));
    await migrateSqlite(db);
    repo = createRuntimeSettingsStore(db);
  });
  const mk = (o: { token?: string | undefined; env?: Record<string, string | undefined> } = {}) =>
    createSecretStore({ repo, token: 'token' in o ? o.token : TOKEN, env: o.env ?? {}, envName: 'URLHAUS_AUTH_KEY', settingKey: URLHAUS_SECRET_KEY, now: () => 5 });

  it('is missing when neither env nor db has a value', async () => {
    const s = mk();
    expect(await s.getKey()).toBeUndefined();
    expect((await s.status()).state).toBe('missing');
  });

  it('uses the db value and stores it only as ciphertext', async () => {
    const s = mk();
    expect(await s.set(`  ${KEY}  `, 'alice')).toEqual({ ok: true });
    expect(await s.getKey()).toBe(KEY);
    const row = await repo.get(URLHAUS_SECRET_KEY);
    expect(row?.value).not.toContain(KEY);
    expect(row?.updatedBy).toBe('alice');
    const st = await s.status();
    expect(st).toMatchObject({ state: 'ui', envSet: false, uiStored: 'set', updatedBy: 'alice' });
    expect(JSON.stringify(st)).not.toContain(KEY);
  });

  it('env wins over the db value, and the db value is reported as stored', async () => {
    await mk().set(KEY, 'alice');
    const s = mk({ env: { URLHAUS_AUTH_KEY: ' env-key-9 ' } });
    expect(await s.getKey()).toBe('env-key-9');
    expect(await s.status()).toMatchObject({ state: 'env', envSet: true, uiStored: 'set' });
  });

  it('blank env does not count as set', async () => {
    await mk().set(KEY, 'alice');
    const s = mk({ env: { URLHAUS_AUTH_KEY: '   ' } });
    expect(await s.getKey()).toBe(KEY);
    expect((await s.status()).envSet).toBe(false);
  });

  it('reads the repo on every call (live swap, no cache)', async () => {
    const s = mk();
    await s.set('first-key', 'a');
    expect(await s.getKey()).toBe('first-key');
    await s.set('second-key', 'a');
    expect(await s.getKey()).toBe('second-key');
    await s.clear('a');
    expect(await s.getKey()).toBeUndefined();
    expect((await s.status()).state).toBe('missing');
  });

  it('a rotated admin token makes the stored key unreadable, never throws', async () => {
    await mk().set(KEY, 'alice');
    const s = mk({ token: 'rotated-token' });
    expect(await s.getKey()).toBeUndefined();
    expect(await s.status()).toMatchObject({ state: 'unreadable', uiStored: 'unreadable' });
  });

  it('env still wins while the stored value is unreadable', async () => {
    await mk().set(KEY, 'alice');
    const s = mk({ token: 'rotated-token', env: { URLHAUS_AUTH_KEY: 'env-key' } });
    expect(await s.getKey()).toBe('env-key');
    expect(await s.status()).toMatchObject({ state: 'env', uiStored: 'unreadable' });
  });

  it('refuses to store without an admin token', async () => {
    const s = mk({ token: undefined });
    expect(await s.set(KEY, 'a')).toEqual({ ok: false, reason: 'unavailable' });
    expect(await repo.get(URLHAUS_SECRET_KEY)).toBeNull();
  });

  it.each([
    ['empty', ''], ['blank', '   '], ['too long', 'a'.repeat(257)], ['shorter than the redactor minimum', 'abc'],
    ['control char', 'ab\ncd'], ['tab', 'ab\tcd'], ['nul', 'ab\0cd'], ['non-ascii', 'klucz-żółć'], ['space inside', 'ab cd'],
  ])('rejects %s', async (_n, v) => {
    expect(await mk().set(v, 'a')).toEqual({ ok: false, reason: 'invalid' });
    expect(await repo.get(URLHAUS_SECRET_KEY)).toBeNull();
  });

  it('a throwing repo reads as unreadable, never leaks or rejects', async () => {
    const broken = { ...repo, get: async () => { throw new Error('db down'); } } as RuntimeSettingsRepository;
    const s = createSecretStore({ repo: broken, token: TOKEN, env: {}, envName: 'X', settingKey: URLHAUS_SECRET_KEY, now: () => 1 });
    expect(await s.getKey()).toBeUndefined();
    expect((await s.status()).state).toBe('unreadable');
  });

  describe('hasKey (a requirement check must fail closed, unlike getKey)', () => {
    it('is false only when nothing is stored anywhere', async () => {
      expect(await mk().hasKey()).toBe(false);
    });
    it('is true for env, for a stored value, and for an unreadable stored value', async () => {
      expect(await mk({ env: { URLHAUS_AUTH_KEY: 'env-key' } }).hasKey()).toBe(true);
      await mk().set(KEY, 'alice');
      expect(await mk().hasKey()).toBe(true);
      expect(await mk({ token: 'rotated-token' }).hasKey()).toBe(true);
      expect(await mk({ token: undefined }).hasKey()).toBe(true);
    });
    it('is true when the settings read fails', async () => {
      const broken = { ...repo, get: async () => { throw new Error('db down'); } } as RuntimeSettingsRepository;
      const s = createSecretStore({ repo: broken, token: TOKEN, env: {}, envName: 'X', settingKey: URLHAUS_SECRET_KEY, now: () => 1 });
      expect(await s.hasKey()).toBe(true);
    });
  });

  it('accepts a key of exactly the redactor minimum length, and the two limits agree', async () => {
    expect(await mk().set('a'.repeat(MIN_SECRET_LEN), 'a')).toEqual({ ok: true });
  });

  it.each([
    ['shorter than the minimum', 'abc'],
    ['containing a space', 'abcd efgh'],
    ['non-latin1 (would throw in a header)', 'klucz-żółw-1'],
    ['longer than the maximum', 'a'.repeat(257)],
  ])('an env key %s is not a usable key: no value is returned, but the key still counts as present (fail closed)', async (_n, bad) => {
    const s = mk({ env: { URLHAUS_AUTH_KEY: bad } });
    expect(await s.getKey()).toBeUndefined();
    expect(await s.hasKey()).toBe(true);
    expect(JSON.stringify(await s.status())).not.toContain(bad);
  });
});
