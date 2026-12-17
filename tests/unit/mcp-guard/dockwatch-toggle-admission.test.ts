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
import { gateIndicatorHooks, DISABLED_EVIDENCE } from '../../../src/dockwatch-gate.js';

const manifest = { tools: [{ name: 'a', description: 'x' }], prompts: [] };
const T0 = 1_000_000;

describe('runtime toggle through the real admission path', () => {
  let raw: Database.Database;
  let guard: McpGuardRepository;
  let dock: ReturnType<typeof createDockwatchStore>;
  let on: boolean;
  let clock: number;
  let n: number;

  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    guard = createMcpGuardStore(db);
    dock = createDockwatchStore(db);
    await dock.acquireLease('s', 'h', 10_000_000, T0);
    await dock.publishSnapshot({ source: 's', holder: 'h', runId: 'r', now: T0, assertions: [],
      indicators: [{ kind: 'host', value: 'evil.example', severity: 'critical' }] }, 10_000_000);
    on = true; clock = T0 + 1000; n = 0;
  });
  afterEach(() => raw.close());

  const admit = (host: string) => {
    const hooks = gateIndicatorHooks({ repo: dock, sources: ['s'], maxAgeMs: 60_000, enabled: async () => on, now: () => clock });
    const svc = createAdmissionService({
      repo: guard, enabled: true, plan: buildDefaultPlan({ requireIndicatorSnapshot: true }),
      now: () => clock + n++, newId: () => `id${n++}`, evidence: hooks.evidence, extraFacts: hooks.extraFacts,
    });
    return svc.admit({
      subjectKey: 'mcp_proxy:svc', manifest,
      sections: { identity: { url: `https://${host}` }, capabilities: {}, execution: {}, policy: {} },
      facts: { manifest, subject: { hosts: [host], packages: [] } } as never,
    });
  };
  const approve = async (r: Awaited<ReturnType<typeof admit>>) =>
    guard.decideReview('mcp_proxy:svc', r.subjectDigest!, r.findingsDigest!, 'approved', 'op', clock);

  it('enforcing: a known-bad host is never admitted, even after approval', async () => {
    const r = await admit('evil.example');
    expect(r.admitted).toBe(false);
    await approve(r);
    expect((await admit('evil.example')).admitted).toBe(false);
  });

  it('enforcing with a stale source holds a clean host (fail closed)', async () => {
    clock = T0 + 120_000;
    const r = await admit('good.example');
    expect(r.admitted).toBe(false);
    expect(r.decision?.reasons.join()).toContain('indicator-snapshot');
  });

  it('off: a stale source and a known-bad host no longer block; evidence is the constant token', async () => {
    on = false;
    clock = T0 + 120_000;
    const r = await admit('evil.example');
    await approve(r);
    expect((await admit('evil.example')).admitted).toBe(true);
    const hooks = gateIndicatorHooks({ repo: dock, sources: ['s'], maxAgeMs: 1, enabled: async () => on });
    expect(await hooks.evidence()).toBe(DISABLED_EVIDENCE);
  });

  it('off then on again: an admitted known-bad host is re-assessed and revoked', async () => {
    on = false;
    await approve(await admit('evil.example'));
    expect((await admit('evil.example')).admitted).toBe(true);
    on = true;
    expect((await admit('evil.example')).admitted).toBe(false);
  });

  it('call guard: an admission bound to the off-token stops passing once enforcement returns', async () => {
    on = false;
    await approve(await admit('evil.example'));
    expect((await admit('evil.example')).admitted).toBe(true);
    const hooks = gateIndicatorHooks({ repo: dock, sources: ['s'], maxAgeMs: 60_000, enabled: async () => on, now: () => clock });
    let nudged = 0;
    const guard2 = createCallGuard({
      repo: guard, enabled: true, now: () => clock, ttlMs: 1000, secrets: { match: async () => [] },
      evidenceFresh: hooks.evidenceFresh, currentEvidence: hooks.evidence, onEvidenceStale: () => { nudged++; },
    });
    const call = () => guard2.checkCall({ caller: { profile: 'p', agent: 'a', authenticated: true, tokenId: 't' }, subjectKey: 'mcp_proxy:svc', args: {} });
    expect((await call()).allowed).toBe(true);
    on = true; // fresh snapshot, so freshness alone would pass; the token mismatch must deny
    expect(await call()).toMatchObject({ allowed: false, reason: 'evidence-stale' });
    expect(nudged).toBeGreaterThan(0);
  });
});
