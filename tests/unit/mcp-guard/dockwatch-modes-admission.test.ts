import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createDockwatchStore } from '../../../src/services/database/adapters/dockwatch-store.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';
import { createAdmissionService } from '../../../src/services/mcp-guard/admission.js';
import { buildDefaultPlan } from '../../../src/services/mcp-guard/defaults.js';
import { createCallGuard } from '../../../src/services/mcp-guard/call-guard.js';
import { gateIndicatorHooks, AUDIT_EVIDENCE, DISABLED_EVIDENCE } from '../../../src/dockwatch-gate.js';

const manifest = { tools: [{ name: 'a', description: 'x' }], prompts: [] };
const T0 = 1_000_000;

describe('audit-only, per-source and whole-guard switches through the real services', () => {
  let raw: Database.Database;
  let guard: McpGuardRepository;
  let dock: ReturnType<typeof createDockwatchStore>;
  let clock: number;
  let n: number;
  let on: boolean;
  let blocking: boolean;
  let guardOn: boolean;
  let active: string[];
  let audits: string[];

  const publish = async (source: string, at: number, indicators: { kind: 'host'; value: string; severity: 'critical' }[] = []) => {
    await dock.acquireLease(source, 'h', 10_000_000, at);
    await dock.publishSnapshot({ source, holder: 'h', runId: `r-${source}-${at}`, now: at, assertions: [], indicators }, 10_000_000);
  };

  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    guard = createMcpGuardStore(db);
    dock = createDockwatchStore(db);
    await publish('a', T0, [{ kind: 'host', value: 'evil.example', severity: 'critical' }]);
    await publish('b', T0);
    clock = T0 + 1000; n = 0; on = true; blocking = true; guardOn = true; active = ['a', 'b']; audits = [];
  });
  afterEach(() => raw.close());

  const hooks = () => gateIndicatorHooks({
    repo: dock, sources: async () => active, maxAgeMs: 60_000, now: () => clock,
    enabled: async () => on, blocking: async () => blocking, onAudit: (f) => audits.push(f.kind),
  });
  const admit = (host: string) => {
    const h = hooks();
    const svc = createAdmissionService({
      repo: guard, enabled: async () => guardOn, plan: buildDefaultPlan({ requireIndicatorSnapshot: true }),
      now: () => clock + n++, newId: () => `id${n++}`, evidence: h.evidence, extraFacts: h.extraFacts,
    });
    return svc.admit({
      subjectKey: 'mcp_proxy:svc', manifest,
      sections: { identity: { url: `https://${host}` }, capabilities: {}, execution: {}, policy: {} },
      facts: { manifest, subject: { hosts: [host], packages: [] } } as never,
    });
  };
  const approve = async (r: Awaited<ReturnType<typeof admit>>) =>
    guard.decideReview('mcp_proxy:svc', r.subjectDigest!, r.findingsDigest!, 'approved', 'op', clock);
  const call = () => {
    const h = hooks();
    return createCallGuard({
      repo: guard, enabled: async () => guardOn, now: () => clock, ttlMs: 1000, secrets: { match: async () => [] },
      evidenceFresh: h.evidenceFresh, currentEvidence: h.evidence,
    }).checkCall({ caller: { profile: 'p', agent: 'a', authenticated: true, tokenId: 't' }, subjectKey: 'mcp_proxy:svc', args: {} });
  };

  it('audit-only: a known-bad host is admitted but logged; token is the audit token', async () => {
    blocking = false;
    await approve(await admit('evil.example'));
    expect((await admit('evil.example')).admitted).toBe(true);
    expect(audits).toContain('match');
    expect(await hooks().evidence()).toBe(AUDIT_EVIDENCE);
  });

  it('audit-only: a stale source is logged, not held, at admission and at call time', async () => {
    blocking = false;
    await approve(await admit('good.example'));
    expect((await admit('good.example')).admitted).toBe(true);
    clock = T0 + 120_000;
    expect((await admit('good.example')).admitted).toBe(true);
    expect((await call()).allowed).toBe(true);
    expect(audits).toContain('snapshot-stale');
  });

  it('audit → enforce: the bound admission is re-assessed and the call is denied', async () => {
    blocking = false;
    await approve(await admit('evil.example'));
    expect((await admit('evil.example')).admitted).toBe(true);
    expect((await call()).allowed).toBe(true);
    blocking = true;
    expect(await call()).toMatchObject({ allowed: false, reason: 'evidence-stale' });
    expect((await admit('evil.example')).admitted).toBe(false);
  });

  it('precedence: enforcement off wins over audit (no audit logging, disabled token)', async () => {
    on = false; blocking = false;
    expect(await hooks().evidence()).toBe(DISABLED_EVIDENCE);
    await admit('evil.example');
    expect(audits).toEqual([]);
  });

  it('all four on/blocking combinations behave as specified', async () => {
    const combos: [boolean, boolean, boolean][] = [[true, true, false], [true, false, true], [false, true, true], [false, false, true]];
    for (const [e, b, admitted] of combos) {
      on = e; blocking = b;
      await approve(await admit('evil.example'));
      expect((await admit('evil.example')).admitted, `on=${e} blocking=${b}`).toBe(admitted);
    }
  });

  it('per source: dropping a stale source un-holds; its snapshot no longer counts', async () => {
    await publish('b', T0 + 100_000);
    clock = T0 + 120_000; // a is stale (120s), b is fresh
    expect((await admit('good.example')).admitted).toBe(false);
    active = ['b'];
    expect((await admit('good.example')).admitted).toBe(false); // needs a fresh review round-trip, but not an indicator hold
    expect((await admit('good.example')).decision?.reasons.join() ?? '').not.toContain('indicator-snapshot');
  });

  it('per source: dropping the source that lists a bad host stops matching it', async () => {
    active = ['b'];
    expect((await admit('evil.example')).decision?.reasons.join() ?? '').not.toContain('indicator-match');
  });

  it('per source: with every source disabled the guard fails closed', async () => {
    active = [];
    const r = await admit('good.example');
    expect(r.admitted).toBe(false);
    expect(r.decision?.reasons.join()).toContain('indicator-snapshot');
  });

  it('whole guard off: admits and passes calls; back on, nothing is admitted until re-assessed', async () => {
    const first = await admit('good.example');
    await approve(first);
    expect((await admit('good.example')).admitted).toBe(true);
    guardOn = false;
    expect((await admit('evil.example')).admitted).toBe(true);
    expect((await call()).allowed).toBe(true);
    guardOn = true;
    expect((await admit('evil.example')).admitted).toBe(false);
  });

  it('a throwing guard switch keeps the guard enforcing', async () => {
    const svc = createAdmissionService({
      repo: guard, enabled: async () => { throw new Error('boom'); }, plan: buildDefaultPlan({ requireIndicatorSnapshot: true }),
      now: () => clock, newId: () => 'x',
    });
    const r = await svc.admit({ subjectKey: 'k', manifest, sections: { identity: {}, capabilities: {}, execution: {}, policy: {} }, facts: { manifest } as never });
    expect(r.admitted).toBe(false);
  });
});
