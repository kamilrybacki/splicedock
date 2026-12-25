import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createDockwatchStore } from '../../../src/services/database/adapters/dockwatch-store.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';
import type { IndicatorInput } from '../../../src/contracts/outbound/dockwatch.js';
import { createAdmissionService } from '../../../src/services/mcp-guard/admission.js';
import { buildDefaultPlan } from '../../../src/services/mcp-guard/defaults.js';
import { evaluateChecks } from '../../../src/services/mcp-guard/checks.js';
import { summarize } from '../../../src/services/mcp-guard/summarize.js';
import { indicatorMatchFacts } from '../../../src/services/mcp-guard/indicator-match.js';
import { gateIndicatorHooks } from '../../../src/dockwatch-gate.js';
import { createCallGuard } from '../../../src/services/mcp-guard/call-guard.js';
import { createPatternSecretMatcher } from '../../../src/services/mcp-guard/secret-patterns.js';

const T0 = 1_000_000;
const manifest = { tools: [{ name: 'a', description: 'x' }], prompts: [] };
type Mode = 'audit' | 'review' | 'block';

describe('indicator enforcement mode x label through the real check', () => {
  const plan = buildDefaultPlan({ requireIndicatorSnapshot: true });
  const base = { manifest: { tools: [], prompts: [] }, indicatorSnapshot: { current: true } };
  const summaryFor = (match: Record<string, unknown>) => {
    const r = evaluateChecks(plan, { ...base, indicatorMatches: { complete: true, matches: [match] } } as never);
    return summarize(r.signals, plan.policy);
  };
  const m = (severity: string, mode?: Mode) => ({
    source: mode ? 'custom:feed' : 'cert', kind: 'host', value: 'evil.example', severity, ...(mode ? { mode } : {}),
  });

  it('built-in matches stay critical regardless of label', () => {
    for (const label of ['malicious', 'suspicious', 'informational', 'high']) {
      const s = summaryFor(m(label));
      expect(s.criticalGroups, label).toHaveLength(1);
      expect(s.reviewGroups, label).toEqual([]);
    }
  });

  it('audit: every label has no effect', () => {
    for (const label of ['malicious', 'suspicious', 'informational']) {
      const s = summaryFor(m(label, 'audit'));
      expect(s.criticalGroups, label).toEqual([]);
      expect(s.reviewGroups, label).toEqual([]);
    }
  });

  it('review: malicious and suspicious are review findings, informational is none', () => {
    expect(summaryFor(m('malicious', 'review')).criticalGroups).toEqual([]);
    expect(summaryFor(m('malicious', 'review')).reviewGroups).toHaveLength(1);
    expect(summaryFor(m('suspicious', 'review')).reviewGroups).toHaveLength(1);
    expect(summaryFor(m('informational', 'review')).reviewGroups).toEqual([]);
  });

  it('block: malicious is critical, suspicious is review, informational is none', () => {
    expect(summaryFor(m('malicious', 'block')).criticalGroups).toHaveLength(1);
    const sus = summaryFor(m('suspicious', 'block'));
    expect(sus.criticalGroups).toEqual([]);
    expect(sus.reviewGroups).toHaveLength(1);
    expect(summaryFor(m('informational', 'block')).reviewGroups).toEqual([]);
  });

  it('an unknown label under a mode has no effect', () => {
    for (const mode of ['review', 'block'] as Mode[]) {
      const s = summaryFor(m('high', mode));
      expect(s.criticalGroups, mode).toEqual([]);
      expect(s.reviewGroups, mode).toEqual([]);
    }
  });
});

describe('indicatorMatchFacts with optional custom sources', () => {
  const fakeRepo = (rows: Record<string, IndicatorInput[]>, revisions: Record<string, number | null>, throwOn: string[] = []) => ({
    currentSnapshot: async (s: string) => {
      if (throwOn.includes(s)) throw new Error('db');
      return revisions[s] == null ? null : { source: s, revision: revisions[s]!, runId: 'r', publishedAt: 0 };
    },
    findIndicators: async (s: string, _rev: number, kind: string, values: readonly string[]) =>
      (rows[s] ?? []).filter(r => r.kind === kind && values.includes(r.value)),
  });
  const subject = { hosts: ['evil.example'], packages: [] };

  it('attaches the mode to optional-source matches and leaves built-ins bare', async () => {
    const repo = fakeRepo(
      { cert: [{ kind: 'host', value: 'evil.example', severity: 'high' }], 'custom:feed': [{ kind: 'host', value: 'evil.example', severity: 'malicious' }] },
      { cert: 1, 'custom:feed': 2 },
    );
    const f = await indicatorMatchFacts(repo, ['cert'], subject, { optionalSources: ['custom:feed'], modeOf: () => 'block' });
    expect(f.complete).toBe(true);
    expect(f.matches.find(x => x.source === 'cert')?.mode).toBeUndefined();
    expect(f.matches.find(x => x.source === 'custom:feed')?.mode).toBe('block');
  });

  it('a missing optional snapshot is skipped and does not make the facts incomplete', async () => {
    const f = await indicatorMatchFacts(fakeRepo({}, { cert: 1, 'custom:feed': null }), ['cert'], subject,
      { optionalSources: ['custom:feed'], modeOf: () => 'audit' });
    expect(f).toEqual({ complete: true, matches: [] });
  });

  it('a repo error for an optional source is skipped, a required error is not', async () => {
    const optionalErr = await indicatorMatchFacts(fakeRepo({}, { cert: 1 }, ['custom:feed']), ['cert'], subject,
      { optionalSources: ['custom:feed'], modeOf: () => 'audit' });
    expect(optionalErr.complete).toBe(true);
    const requiredErr = await indicatorMatchFacts(fakeRepo({}, {}, ['cert']), ['cert'], subject);
    expect(requiredErr.complete).toBe(false);
  });
});

describe('dockwatch gate: per-source modes and optional sources', () => {
  let raw: Database.Database;
  let guard: McpGuardRepository;
  let dock: ReturnType<typeof createDockwatchStore>;
  let clock: number;
  let n: number;
  let required: string[];
  let optional: string[];
  let modes: Record<string, Mode>;
  let sourceAudits: { source: string; kind: string; label: string; mode: string }[];

  const publish = async (source: string, at: number, indicators: IndicatorInput[] = []) => {
    await dock.acquireLease(source, 'h', 10_000_000, at);
    return dock.publishSnapshot({ source, holder: 'h', runId: `r-${source}-${at}`, now: at, assertions: [], indicators }, 10_000_000);
  };

  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    guard = createMcpGuardStore(db);
    dock = createDockwatchStore(db);
    await publish('cert', T0);
    clock = T0 + 1000; n = 0; required = ['cert']; optional = []; modes = {}; sourceAudits = [];
  });
  afterEach(() => raw.close());

  const hooks = () => gateIndicatorHooks({
    repo: dock, sources: async () => required, optionalSources: async () => new Map(optional.map((s) => [s, modes[s] ?? 'audit'])),
    maxAgeMs: 60_000, now: () => clock,
    enabled: async () => true, blocking: async () => true,
    onSourceAudit: (info) => sourceAudits.push(info),
  });
  const facts = (host: string) => ({ manifest, subject: { hosts: [host], packages: [] } }) as never;
  const admit = (host: string) => {
    const h = hooks();
    const svc = createAdmissionService({
      repo: guard, enabled: async () => true, plan: buildDefaultPlan({ requireIndicatorSnapshot: true }),
      now: () => clock + n++, newId: () => `id${n++}`, evidence: h.evidence, extraFacts: h.extraFacts,
    });
    return svc.admit({
      subjectKey: 'mcp_proxy:svc', manifest,
      sections: { identity: { url: `https://${host}` }, capabilities: {}, execution: {}, policy: {} },
      facts: facts(host),
    });
  };
  const approve = async (r: Awaited<ReturnType<typeof admit>>) =>
    guard.decideReview('mcp_proxy:svc', r.subjectDigest!, r.findingsDigest!, 'approved', 'op', clock);

  it('an optional source with no snapshot keeps facts complete and does not hold', async () => {
    optional = ['custom:feed'];
    const f = await hooks().extraFacts(facts('good.example'));
    expect(f['indicatorMatches']).toMatchObject({ complete: true, matches: [] });
    expect(f['indicatorSnapshot']).toEqual({ current: true });
  });

  it('a custom snapshot revision change re-binds the evidence token', async () => {
    optional = ['custom:feed'];
    await publish('custom:feed', T0, [{ kind: 'host', value: 'x.example', severity: 'suspicious' }]);
    const t1 = await hooks().evidence();
    await publish('custom:feed', T0 + 500, [{ kind: 'host', value: 'x.example', severity: 'suspicious' }]);
    const t2 = await hooks().evidence();
    expect(t1).toContain('custom:feed@');
    expect(t2).toContain('custom:feed@');
    expect(t1).not.toBe(t2);
  });

  it('optional sources without a snapshot contribute nothing to the token', async () => {
    optional = ['custom:feed', 'custom:none'];
    await publish('custom:feed', T0, [{ kind: 'host', value: 'x.example', severity: 'suspicious' }]);
    const token = await hooks().evidence();
    expect(token).toContain('custom:feed@');
    expect(token).not.toContain('custom:none');
  });

  it('a stale or missing custom snapshot never holds', async () => {
    optional = ['custom:feed']; modes['custom:feed'] = 'block';
    await publish('custom:feed', T0 - 10_000_000, [{ kind: 'host', value: 'old.example', severity: 'malicious' }]);
    const f = await hooks().extraFacts(facts('good.example'));
    expect(f['indicatorSnapshot']).toEqual({ current: true });
    const first = await admit('good.example');
    await approve(first);
    expect((await admit('good.example')).admitted).toBe(true);
  });

  it('onSourceAudit fires for audit mode and for informational, with no value in the payload', async () => {
    optional = ['custom:feed']; modes['custom:feed'] = 'audit';
    await publish('custom:feed', T0, [{ kind: 'host', value: 'evil.example', severity: 'malicious' }]);
    await hooks().extraFacts(facts('evil.example'));
    expect(sourceAudits).toEqual([{ source: 'custom:feed', kind: 'host', label: 'malicious', mode: 'audit' }]);
    expect(Object.keys(sourceAudits[0])).not.toContain('value');

    sourceAudits = []; modes['custom:feed'] = 'block';
    await publish('custom:feed', T0 + 1, [{ kind: 'host', value: 'info.example', severity: 'informational' }]);
    await hooks().extraFacts(facts('info.example'));
    expect(sourceAudits).toEqual([{ source: 'custom:feed', kind: 'host', label: 'informational', mode: 'block' }]);
  });

  it('an audit-mode custom hit admits clean while the same hit in block mode with a malicious label is denied', async () => {
    optional = ['custom:feed'];
    await publish('custom:feed', T0, [{ kind: 'host', value: 'evil.example', severity: 'malicious' }]);
    modes['custom:feed'] = 'audit';
    const first = await admit('evil.example');
    await approve(first);
    const audited = await admit('evil.example');
    expect(audited.admitted).toBe(true);
    expect(audited.decision?.verdict).toBe('clean');

    modes['custom:feed'] = 'block';
    const blocked = await admit('evil.example');
    expect(blocked.admitted).toBe(false);
    expect(blocked.decision?.action).toBe('deny');
  });

  describe('calls to an admitted upstream', () => {
    const calls = (host: string) => {
      const h = hooks();
      return createCallGuard({
        repo: guard, enabled: true, now: () => clock, ttlMs: 500, secrets: createPatternSecretMatcher(),
        evidenceFresh: h.evidenceFresh, currentEvidence: h.evidence, staleSources: h.staleSources,
        reassess: async () => { await admit(host); },
      });
    };
    const call = (host: string) => calls(host).checkCall({
      caller: { profile: 'p', agent: 'a', authenticated: true, tokenId: 't' }, subjectKey: 'mcp_proxy:svc', args: {},
    });

    it('go on while the first custom source has no data yet, in every mode', async () => {
      required = [];
      // Custom sources only: the plan has no snapshot check, as in main().
      const plan = buildDefaultPlan({ matchIndicators: true });
      const h = hooks();
      const assess = () => createAdmissionService({
        repo: guard, enabled: async () => true, plan, now: () => clock + n++, newId: () => `id${n++}`, capture: h.capture,
      }).admit({
        subjectKey: 'mcp_proxy:svc', manifest,
        sections: { identity: { url: 'https://evil.example' }, capabilities: {}, execution: {}, policy: {} }, facts: facts('evil.example'),
      });
      const guarded = createCallGuard({
        repo: guard, enabled: true, now: () => clock, ttlMs: 500, secrets: createPatternSecretMatcher(),
        evidenceFresh: h.evidenceFresh, currentEvidence: h.evidence, reassess: async () => { await assess(); },
      });
      const callIt = () => guarded.checkCall({
        caller: { profile: 'p', agent: 'a', authenticated: true, tokenId: 't' }, subjectKey: 'mcp_proxy:svc', args: {},
      });
      optional = ['custom:feed'];
      await approve(await assess());
      expect((await assess()).admitted).toBe(true);
      for (const mode of ['audit', 'review', 'block'] as const) {
        modes['custom:feed'] = mode;
        expect(await callIt(), mode).toMatchObject({ allowed: true });
      }
      // The first snapshot is compared at the next call.
      await publish('custom:feed', T0, [{ kind: 'host', value: 'evil.example', severity: 'malicious' }]);
      expect(await callIt()).toEqual({ allowed: false, reason: 'not-admitted' });
    });

    it('meet a changed mode at the next call', async () => {
      optional = ['custom:feed']; modes['custom:feed'] = 'audit';
      await publish('custom:feed', T0, [{ kind: 'host', value: 'evil.example', severity: 'malicious' }]);
      await approve(await admit('evil.example'));
      await admit('evil.example');
      expect(await call('evil.example')).toMatchObject({ allowed: true });
      modes['custom:feed'] = 'block';
      expect(await call('evil.example')).toEqual({ allowed: false, reason: 'not-admitted' });
    });

    it('name the source whose mode changed when the upstream cannot be checked again', async () => {
      optional = ['custom:feed']; modes['custom:feed'] = 'audit';
      await publish('custom:feed', T0);
      await approve(await admit('good.example'));
      await admit('good.example');
      modes['custom:feed'] = 'review';
      const h = hooks();
      const offline = createCallGuard({
        repo: guard, enabled: true, now: () => clock, ttlMs: 500, secrets: createPatternSecretMatcher(), currentEvidence: h.evidence,
      });
      expect(await offline.checkCall({
        caller: { profile: 'p', agent: 'a', authenticated: true, tokenId: 't' }, subjectKey: 'mcp_proxy:svc', args: {},
      })).toEqual({ allowed: false, reason: 'evidence-stale', cause: 'revision', staleSources: ['custom:feed'] });
    });
  });
});
