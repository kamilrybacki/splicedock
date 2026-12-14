import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';
import type { DockwatchRepository, SnapshotRow } from '../../../src/contracts/outbound/dockwatch.js';
import { createAdmissionService } from '../../../src/services/mcp-guard/admission.js';
import { buildDefaultPlan } from '../../../src/services/mcp-guard/defaults.js';
import { evaluateChecks } from '../../../src/services/mcp-guard/checks.js';
import { indicatorSnapshotFacts } from '../../../src/services/mcp-guard/snapshot-facts.js';

const manifest = { tools: [{ name: 'a', description: 'x' }], prompts: [] };
const base = {
  subjectKey: 'mcp_proxy:svc', manifest,
  sections: { identity: { url: 'https://x' }, capabilities: {}, execution: {}, policy: {} },
};
const snap = (publishedAt: number): SnapshotRow => ({ source: 'urlhaus', revision: 1, runId: 'r', publishedAt });
const dw = (rows: Record<string, SnapshotRow | null>): Pick<DockwatchRepository, 'currentSnapshot'> => ({
  currentSnapshot: async s => rows[s] ?? null,
});

describe('indicator-snapshot check', () => {
  it('is required only when the plan opts in', () => {
    expect(buildDefaultPlan().policy.requiredChecks).toEqual(['manifest-hygiene']);
    expect(buildDefaultPlan({ requireIndicatorSnapshot: true }).policy.requiredChecks)
      .toEqual(['manifest-hygiene', 'indicator-snapshot', 'indicator-match']);
  });
  it('is failed without snapshot facts and complete with a current one', () => {
    const plan = buildDefaultPlan({ requireIndicatorSnapshot: true });
    expect(evaluateChecks(plan, { manifest } as never).coverage['indicator-snapshot']).toBe('failed');
    expect(evaluateChecks(plan, { manifest, indicatorSnapshot: { current: true } } as never).coverage['indicator-snapshot']).toBe('complete');
    expect(evaluateChecks(plan, { manifest, indicatorSnapshot: { current: false } } as never).coverage['indicator-snapshot']).toBe('failed');
  });
});

describe('indicatorSnapshotFacts', () => {
  it('is current only when every source has a snapshot within maxAge', async () => {
    const repo = dw({ a: snap(900), b: snap(950) });
    expect(await indicatorSnapshotFacts(repo, ['a', 'b'], 200, 1000)).toEqual({ current: true });
    expect(await indicatorSnapshotFacts(repo, ['a', 'b'], 80, 1000)).toEqual({ current: false });
    expect(await indicatorSnapshotFacts(repo, ['a', 'missing'], 200, 1000)).toEqual({ current: false });
    expect(await indicatorSnapshotFacts(repo, [], 200, 1000)).toEqual({ current: false });
  });
  it('treats a repository error as not current (fail closed)', async () => {
    const repo = { currentSnapshot: async () => { throw new Error('db down'); } };
    expect(await indicatorSnapshotFacts(repo, ['a'], 200, 1000)).toEqual({ current: false });
  });
});

describe('admission activation gate', () => {
  let raw: Database.Database;
  let repo: McpGuardRepository;
  let n = 0;
  let rows: Record<string, SnapshotRow | null>;
  const svc = () => createAdmissionService({
    repo, enabled: true, plan: buildDefaultPlan({ requireIndicatorSnapshot: true }),
    now: () => 100 + n++, newId: () => `a${n++}`,
    extraFacts: async () => ({
      indicatorSnapshot: await indicatorSnapshotFacts(dw(rows), ['urlhaus'], 500, 1000),
      indicatorMatches: { complete: true, matches: [] },
    }),
  });
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createMcpGuardStore(db);
    rows = { urlhaus: null };
  });
  afterEach(() => raw.close());

  it('keeps the route disabled while initial evidence is missing, even after review approval', async () => {
    const s = svc();
    const first = await s.admit({ ...base, facts: { manifest } as never });
    expect(first.admitted).toBe(false);
    expect(first.decision?.reasons.join()).toContain('required-coverage:indicator-snapshot');
    await repo.decideReview(base.subjectKey, first.subjectDigest!, first.findingsDigest!, 'approved', 'op', 200);
    expect((await s.admit({ ...base, facts: { manifest } as never })).admitted).toBe(false);
  });

  it('activates once a current snapshot exists and withdraws when it goes stale', async () => {
    const s = svc();
    rows = { urlhaus: snap(900) };
    const first = await s.admit({ ...base, facts: { manifest } as never });
    await repo.decideReview(base.subjectKey, first.subjectDigest!, first.findingsDigest!, 'approved', 'op', 200);
    expect((await s.admit({ ...base, facts: { manifest } as never })).admitted).toBe(true);
    rows = { urlhaus: snap(100) };
    expect((await s.admit({ ...base, facts: { manifest } as never })).admitted).toBe(false);
  });
});
