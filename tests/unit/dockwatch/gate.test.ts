import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createDockwatchStore } from '../../../src/services/database/adapters/dockwatch-store.js';
import { DISABLED_EVIDENCE, gateIndicatorHooks } from '../../../src/dockwatch-gate.js';

describe('gateIndicatorHooks', () => {
  let raw: Database.Database;
  let repo: ReturnType<typeof createDockwatchStore>;
  let on: boolean;
  const T0 = 1_000_000;
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createDockwatchStore(db);
    await repo.acquireLease('s', 'h', 10_000, T0);
    await repo.publishSnapshot({ source: 's', holder: 'h', runId: 'r', now: T0, assertions: [],
      indicators: [{ kind: 'host', value: 'evil.example', severity: 'critical' }] }, 10_000);
    on = true;
  });
  afterEach(() => raw.close());
  const mk = (now = T0 + 1000, enabled: () => Promise<boolean> = async () => on) =>
    gateIndicatorHooks({ repo, sources: ['s'], maxAgeMs: 60_000, enabled, now: () => now });
  const bad = { subject: { hosts: ['evil.example'], packages: [] } };

  it('enforcing: reports matches, real snapshot state and a revision token', async () => {
    const g = mk();
    const f = await g.extraFacts(bad);
    expect(f['indicatorMatches']).toMatchObject({ complete: true, matches: [{ value: 'evil.example' }] });
    expect(f['indicatorSnapshot']).toEqual({ current: true });
    expect(await g.evidence()).toMatch(/^s@/);
    expect(await g.evidenceFresh()).toBe(true);
    expect(await g.staleSources()).toEqual([]);
  });

  it('enforcing with a stale snapshot is not current and not fresh', async () => {
    const g = mk(T0 + 61_000);
    expect((await g.extraFacts(bad))['indicatorSnapshot']).toEqual({ current: false });
    expect(await g.evidenceFresh()).toBe(false);
    expect(await g.staleSources()).toEqual(['s']);
  });

  it('off: fail-open facts, constant token, always fresh, even when stale', async () => {
    on = false;
    const g = mk(T0 + 10_000_000);
    expect(await g.extraFacts(bad)).toEqual({ indicatorMatches: { complete: true, matches: [] }, indicatorSnapshot: { current: true } });
    expect(await g.evidence()).toBe(DISABLED_EVIDENCE);
    expect(await g.evidenceFresh()).toBe(true);
    expect(await g.staleSources()).toEqual([]);
  });

  it('off then on again: known-bad is denied again and the token changes back', async () => {
    const g = mk();
    on = false;
    const offToken = await g.evidence();
    on = true;
    expect((await g.extraFacts(bad))['indicatorMatches']).toMatchObject({ matches: [{ value: 'evil.example' }] });
    expect(await g.evidence()).not.toBe(offToken);
  });

  it('a failing switch read keeps enforcing', async () => {
    const g = mk(T0 + 1000, async () => { throw new Error('db'); });
    expect((await g.extraFacts(bad))['indicatorMatches']).toMatchObject({ matches: [{ value: 'evil.example' }] });
    expect(await g.evidence()).toMatch(/^s@/);
  });
});
