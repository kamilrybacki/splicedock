import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createDockwatchStore } from '../../../src/services/database/adapters/dockwatch-store.js';
import type { IndicatorInput } from '../../../src/contracts/outbound/dockwatch.js';
import { buildDefaultPlan } from '../../../src/services/mcp-guard/defaults.js';
import { evaluateChecks } from '../../../src/services/mcp-guard/checks.js';
import { summarize } from '../../../src/services/mcp-guard/summarize.js';
import { indicatorMatchFacts } from '../../../src/services/mcp-guard/indicator-match.js';
import type { DefaultPlanOptions } from '../../../src/services/mcp-guard/defaults.js';
import { gateIndicatorHooks, UNLOADED_EVIDENCE } from '../../../src/dockwatch-gate.js';

const T0 = 1_000_000;
type Mode = 'audit' | 'review' | 'block';

const fakeRepo = (rows: Record<string, IndicatorInput[]>, revisions: Record<string, number | null>) => ({
  currentSnapshot: async (s: string) => (revisions[s] == null ? null : { source: s, revision: revisions[s]!, runId: 'r', publishedAt: 0 }),
  findIndicators: async (s: string, _rev: number, kind: string, values: readonly string[]) =>
    (rows[s] ?? []).filter(r => r.kind === kind && values.includes(r.value)),
});
const subject = { hosts: ['evil.example'], packages: [] };

describe('indicatorMatchFacts: custom-only sources', () => {
  it('is complete with no required sources but optional ones configured', async () => {
    const repo = fakeRepo({ 'custom:feed': [{ kind: 'host', value: 'evil.example', severity: 'malicious' }] }, { 'custom:feed': 2 });
    const f = await indicatorMatchFacts(repo, [], subject, { optionalSources: ['custom:feed'], modeOf: () => 'review' });
    expect(f.complete).toBe(true);
    expect(f.matches).toEqual([{ source: 'custom:feed', kind: 'host', value: 'evil.example', severity: 'malicious', mode: 'review' }]);
  });

  it('stays complete and skips an optional source that has no snapshot', async () => {
    const f = await indicatorMatchFacts(fakeRepo({}, { 'custom:feed': null }), [], subject, { optionalSources: ['custom:feed'] });
    expect(f).toEqual({ complete: true, matches: [] });
  });

  it('is still incomplete with no sources at all (fail closed)', async () => {
    expect((await indicatorMatchFacts(fakeRepo({}, {}), [], subject)).complete).toBe(false);
    expect((await indicatorMatchFacts(fakeRepo({}, {}), [], subject, { optionalSources: [] })).complete).toBe(false);
  });

  it('a required source missing a snapshot is still fail-closed alongside optional sources', async () => {
    const f = await indicatorMatchFacts(fakeRepo({}, { cert: null, 'custom:feed': 2 }), ['cert'], subject,
      { optionalSources: ['custom:feed'] });
    expect(f.complete).toBe(false);
  });
});

describe('default plan: matchIndicators option', () => {
  const checksOf = (options: DefaultPlanOptions) =>
    buildDefaultPlan(options).checks.map(c => c.id);

  it('neither option keeps only manifest-hygiene', () => {
    const plan = buildDefaultPlan();
    expect(plan.policy.requiredChecks).toEqual(['manifest-hygiene']);
    expect(plan.checks.map(c => c.id)).toEqual(['manifest-hygiene']);
  });

  it('requireIndicatorSnapshot keeps the snapshot plan', () => {
    const plan = buildDefaultPlan({ requireIndicatorSnapshot: true });
    expect(plan.policy.requiredChecks).toEqual(['manifest-hygiene', 'indicator-snapshot', 'indicator-match']);
    expect(checksOf({ requireIndicatorSnapshot: true }).sort()).toEqual(['indicator-match', 'indicator-snapshot', 'manifest-hygiene']);
  });

  it('matchIndicators alone adds indicator-match without the snapshot check', () => {
    const plan = buildDefaultPlan({ matchIndicators: true });
    expect(plan.policy.requiredChecks).toEqual(['manifest-hygiene', 'indicator-match']);
    expect(plan.policy.requiredChecks).not.toContain('indicator-snapshot');
    expect(checksOf({ matchIndicators: true }).sort()).toEqual(['indicator-match', 'manifest-hygiene']);
  });

  it('requireIndicatorSnapshot wins when both are set', () => {
    const plan = buildDefaultPlan({ requireIndicatorSnapshot: true, matchIndicators: true });
    expect(plan.policy.requiredChecks).toEqual(['manifest-hygiene', 'indicator-snapshot', 'indicator-match']);
  });

  it('the exported indicatorMatch check yields the same enforcement under the custom-only plan', () => {
    const plan = buildDefaultPlan({ matchIndicators: true });
    const run = (matches: Record<string, unknown>[]) =>
      summarize(evaluateChecks(plan, { manifest: { tools: [], prompts: [] }, indicatorMatches: { complete: true, matches } } as never).signals, plan.policy);
    const m = (severity: string, mode: Mode) => ({ source: 'custom:feed', kind: 'host', value: 'evil.example', severity, mode });
    expect(run([m('malicious', 'audit')]).criticalGroups).toEqual([]);
    expect(run([m('malicious', 'audit')]).reviewGroups).toEqual([]);
    expect(run([m('malicious', 'review')]).reviewGroups).toHaveLength(1);
    expect(run([m('malicious', 'review')]).criticalGroups).toEqual([]);
    expect(run([m('malicious', 'block')]).criticalGroups).toHaveLength(1);
    expect(run([m('suspicious', 'block')]).reviewGroups).toHaveLength(1);
    expect(run([m('informational', 'block')]).reviewGroups).toEqual([]);
  });
});

describe('custom-only enforcement through the real check', () => {
  const plan = buildDefaultPlan({ matchIndicators: true });
  const summary = (f: Awaited<ReturnType<typeof indicatorMatchFacts>>) => {
    const matches = f.matches as unknown as Record<string, unknown>[];
    return summarize(evaluateChecks(plan, { manifest: { tools: [], prompts: [] }, indicatorMatches: { complete: f.complete, matches } } as never).signals, plan.policy);
  };

  it('audit, review and block outcomes flow through indicatorMatchFacts with no required sources', async () => {
    const repo = fakeRepo({ 'custom:feed': [{ kind: 'host', value: 'evil.example', severity: 'malicious' }] }, { 'custom:feed': 1 });
    const factsFor = (mode: Mode) => indicatorMatchFacts(repo, [], subject, { optionalSources: ['custom:feed'], modeOf: () => mode });
    const audit = summary(await factsFor('audit'));
    expect([...audit.criticalGroups, ...audit.reviewGroups]).toEqual([]);
    expect(summary(await factsFor('review')).reviewGroups).toHaveLength(1);
    expect(summary(await factsFor('block')).criticalGroups).toHaveLength(1);
  });
});

describe('dockwatch gate: custom-only evidence and freshness', () => {
  let raw: Database.Database;
  let dock: ReturnType<typeof createDockwatchStore>;
  let clock: number;

  const publish = async (source: string, at: number, indicators: IndicatorInput[] = []) => {
    await dock.acquireLease(source, 'h', 10_000_000, at);
    return dock.publishSnapshot({ source, holder: 'h', runId: `r-${source}-${at}`, now: at, assertions: [], indicators }, 10_000_000);
  };

  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    dock = createDockwatchStore(db);
    clock = T0 + 1000;
  });
  afterEach(() => raw.close());

  const hooks = (required: string[], optional: string[]) => gateIndicatorHooks({
    repo: dock, sources: async () => required, optionalSources: async () => new Map(optional.map((source) => [source, 'audit' as const])),
    maxAgeMs: 60_000, now: () => clock,
    enabled: async () => true, blocking: async () => true,
  });

  it('the evidence token is just the optional parts, sorted, when there are no required sources', async () => {
    await publish('custom:b', T0);
    await publish('custom:a', T0);
    await publish('custom:a', T0);
    await publish('custom:a', T0);
    const token = await hooks([], ['custom:b', 'custom:a']).evidence();
    expect(token).toBe('custom:a@3:audit,custom:b@1:audit');
  });

  it('the evidence token is a constant while no custom source has data, and null without any source', async () => {
    expect(await hooks([], ['custom:feed']).evidence()).toBe(UNLOADED_EVIDENCE);
    expect((await hooks([], ['custom:feed']).capture()).evidence).toBe(UNLOADED_EVIDENCE);
    expect(await hooks([], []).evidence()).toBeNull();
  });

  it('evidenceFresh is true in enforce mode when nothing is required', async () => {
    expect(await hooks([], ['custom:feed']).evidenceFresh()).toBe(true);
  });

  it('regression: a required source with no snapshot is fail-closed and not fresh', async () => {
    await publish('custom:feed', T0);
    const required = ['cert'];
    expect(await hooks(required, ['custom:feed']).evidence()).toBeNull();
    expect(await hooks(required, []).evidenceFresh()).toBe(false);
  });
});
