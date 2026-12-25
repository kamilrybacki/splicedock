import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createRuntimeSettingsStore } from '../../../src/services/database/adapters/runtime-settings-store.js';
import { createRuntimeFlags, DOCKWATCH_ENFORCEMENT, DOCKWATCH_FEEDS } from '../../../src/services/runtime-settings/index.js';
import type { RuntimeSettingsRepository } from '../../../src/contracts/outbound/runtime-settings.js';

describe('runtime flags', () => {
  let raw: Database.Database;
  let repo: RuntimeSettingsRepository;
  let t: number;
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createRuntimeSettingsStore(db);
    t = 1000;
  });
  afterEach(() => raw.close());
  const mk = (over: Record<string, unknown> = {}) => createRuntimeFlags({ repo, now: () => t, ttlMs: 100, ...over });

  it('defaults to enabled and reports no writer', async () => {
    const f = mk();
    expect(await f.isEnabled(DOCKWATCH_ENFORCEMENT)).toBe(true);
    const row = (await f.list()).find((x) => x.key === DOCKWATCH_FEEDS);
    expect(row).toMatchObject({ enabled: true, updatedAt: null, updatedBy: null });
  });

  it('rejects unknown keys and treats them as off', async () => {
    const f = mk();
    expect(await f.set('nope', true, 'a')).toEqual({ ok: false, reason: 'unknown' });
    expect(await f.isEnabled('nope')).toBe(false);
  });

  it('a write is visible at once, records the actor, and survives a new instance (restart)', async () => {
    const f = mk();
    expect(await f.set(DOCKWATCH_ENFORCEMENT, false, 'kamil')).toEqual({ ok: true, enabled: false });
    expect(await f.isEnabled(DOCKWATCH_ENFORCEMENT)).toBe(false);
    const g = mk();
    expect(await g.isEnabled(DOCKWATCH_ENFORCEMENT)).toBe(false);
    expect((await g.list()).find((x) => x.key === DOCKWATCH_ENFORCEMENT)).toMatchObject({ updatedBy: 'kamil', updatedAt: 1000 });
  });

  it('another replica sees the change after the TTL, not before', async () => {
    const a = mk();
    const b = mk();
    expect(await b.isEnabled(DOCKWATCH_FEEDS)).toBe(true);
    await a.set(DOCKWATCH_FEEDS, false, 'x');
    expect(await b.isEnabled(DOCKWATCH_FEEDS)).toBe(true);
    t += 101;
    expect(await b.isEnabled(DOCKWATCH_FEEDS)).toBe(false);
  });

  it('another replica sees the change at once when it is told to look again', async () => {
    const a = mk();
    const b = mk();
    expect(await b.isEnabled(DOCKWATCH_FEEDS)).toBe(true);
    await a.set(DOCKWATCH_FEEDS, false, 'x');
    b.invalidate();
    expect(await b.isEnabled(DOCKWATCH_FEEDS)).toBe(false);
  });

  it('keeps the last value when it is told to look again and the database does not answer', async () => {
    const flaky = { ...repo };
    const f = mk({ repo: flaky });
    await f.set(DOCKWATCH_ENFORCEMENT, false, 'x');
    flaky.get = async () => { throw new Error('db down'); };
    f.invalidate();
    expect(await f.isEnabled(DOCKWATCH_ENFORCEMENT)).toBe(false);
  });

  it('flips back on and keeps the toggles independent', async () => {
    const f = mk();
    await f.set(DOCKWATCH_FEEDS, false, 'x');
    expect(await f.isEnabled(DOCKWATCH_ENFORCEMENT)).toBe(true);
    await f.set(DOCKWATCH_FEEDS, true, 'y');
    expect(await f.isEnabled(DOCKWATCH_FEEDS)).toBe(true);
  });

  it('onChange fires after a write; its failure never fails the write', async () => {
    const seen: Array<[string, boolean]> = [];
    const f = mk({ onChange: async (k: string, e: boolean) => { seen.push([k, e]); throw new Error('boom'); } });
    expect(await f.set(DOCKWATCH_ENFORCEMENT, false, 'x')).toMatchObject({ ok: true });
    expect(seen).toEqual([[DOCKWATCH_ENFORCEMENT, false]]);
  });

  it('an unreadable store never throws: last known value, else default', async () => {
    const broken: RuntimeSettingsRepository = { get: async () => { throw new Error('db down'); }, set: async () => undefined, delete: async () => undefined };
    const f = createRuntimeFlags({ repo: broken, now: () => t, ttlMs: 100 });
    expect(await f.isEnabled(DOCKWATCH_ENFORCEMENT)).toBe(true);
    const h = mk();
    await h.set(DOCKWATCH_ENFORCEMENT, false, 'x');
    const flaky = { get: repo.get, set: repo.set, delete: repo.delete } as RuntimeSettingsRepository;
    const k = createRuntimeFlags({ repo: flaky, now: () => t, ttlMs: 100 });
    expect(await k.isEnabled(DOCKWATCH_ENFORCEMENT)).toBe(false);
  });
});

describe('runtime registry additions', () => {
  it('feed keys are path-safe and distinct per source', async () => {
    const { feedFeatureKey, feedFeatures } = await import('../../../src/services/runtime-settings/index.js');
    expect(feedFeatureKey('certpl:domains')).toBe('dockwatch.feed.certpl_domains');
    expect(feedFeatureKey('urlhaus:hosts')).not.toBe(feedFeatureKey('threatcafe'));
    expect(feedFeatures(['threatcafe'])[0]?.warning).toContain('fail-closed');
  });
});
