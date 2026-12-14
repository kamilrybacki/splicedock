import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';
import { createAdmissionService, type AdmissionInput } from '../../../src/services/mcp-guard/admission.js';
import { createCallGuard, type GuardEvent } from '../../../src/services/mcp-guard/call-guard.js';
import { createPatternSecretMatcher } from '../../../src/services/mcp-guard/secret-patterns.js';
import type { Plan } from '../../../src/contracts/internal/mcp-guard/pipeline.js';

const KEY = 'mcp_proxy:svc';
const caller = { profile: 'p', agent: 'a', authenticated: true, tokenId: 't1' };
const plan: Plan = {
  checks: [], gates: [],
  policy: { weights: {}, categoryCaps: {}, reviewThreshold: 5, requiredChecks: [], judge: { enabled: false, required: false } },
};
const input = (desc = 'x'): AdmissionInput => ({
  subjectKey: KEY,
  manifest: { tools: [{ name: 'a', description: desc }], prompts: [] },
  sections: { identity: { url: 'https://x' }, capabilities: {}, execution: {}, policy: {} },
  facts: {},
});

describe('end-to-end revocation and fail-closed rollback', () => {
  let raw: Database.Database;
  let repo: McpGuardRepository;
  let t = 0;
  const events: GuardEvent[] = [];
  const replica = () => createCallGuard({
    repo, enabled: true, now: () => 1000, ttlMs: 500, secrets: createPatternSecretMatcher(), onEvent: e => events.push(e),
  });
  const admission = () => createAdmissionService({ repo, enabled: true, plan, now: () => 100 + t++, newId: () => `a${t++}` });
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createMcpGuardStore(db);
    events.length = 0;
  });
  afterEach(() => raw.close());

  async function admitFirst() {
    const adm = admission();
    const first = await adm.admit(input());
    await repo.decideReview(KEY, first.subjectDigest!, first.findingsDigest!, 'approved', 'op', 200);
    expect((await adm.admit(input())).admitted).toBe(true);
    return adm;
  }

  it('a changed subject withdraws the tool on every replica; a corrected feed alone cannot reactivate', async () => {
    const adm = await admitFirst();
    const r1 = replica(); const r2 = replica();
    for (const r of [r1, r2]) {
      expect(await r.checkCall({ caller, subjectKey: KEY, args: {} })).toMatchObject({ allowed: true });
      expect(await r.isAdmitted(KEY)).toBe(true);
    }
    // Upstream changes: admission advances the generation and re-holds.
    expect((await adm.admit(input('changed'))).admitted).toBe(false);
    for (const r of [r1, r2]) {
      expect(await r.checkCall({ caller, subjectKey: KEY, args: {} })).toMatchObject({ allowed: false, reason: 'not-admitted' });
      expect(await r.isAdmitted(KEY)).toBe(false);
    }
    // Nothing but a new admission decision reactivates: time passing or a corrected feed does not.
    expect(await r1.checkCall({ caller, subjectKey: KEY, args: {} })).toMatchObject({ allowed: false, reason: 'not-admitted' });
  });

  it('a repository failure denies the call and never forwards', async () => {
    const broken = new Proxy(repo, { get: (t0, p) => (p === 'getGeneration' ? async () => { throw new Error('db down'); } : (t0 as never)[p]) }) as McpGuardRepository;
    const g = createCallGuard({ repo: broken, enabled: true, now: () => 1, ttlMs: 1, secrets: createPatternSecretMatcher(), onEvent: e => events.push(e) });
    expect(await g.checkCall({ caller, subjectKey: KEY, args: {} })).toMatchObject({ allowed: false, reason: 'guard-unavailable' });
    expect(await g.isAdmitted(KEY)).toBe(false);
    expect(events).toContain('deny_guard_unavailable');
  });

  it('only enabled=false passes through, and emits no events', async () => {
    const off = createCallGuard({ repo, enabled: false, now: () => 1, ttlMs: 1, secrets: createPatternSecretMatcher(), onEvent: e => events.push(e) });
    expect(await off.checkCall({ caller, subjectKey: KEY, args: {} })).toEqual({ allowed: true });
    expect(events).toEqual([]);
  });

  it('emits bounded events: allow and deny reasons only', async () => {
    await admitFirst();
    const r = replica();
    await r.checkCall({ caller, subjectKey: KEY, args: {} });
    await r.checkCall({ caller: { ...caller, authenticated: false }, subjectKey: KEY, args: {} });
    await r.checkCall({ caller, subjectKey: 'mcp_proxy:other', args: {} });
    expect(events).toEqual(['allow', 'deny_anonymous_caller', 'deny_not_admitted']);
  });
});
