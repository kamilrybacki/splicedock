import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';
import { createAdmissionService, type AdmissionInput } from '../../../src/services/mcp-guard/admission.js';
import type { Plan } from '../../../src/contracts/internal/mcp-guard/pipeline.js';

const emptyPlan: Plan = {
  checks: [], gates: [],
  policy: { weights: {}, categoryCaps: {}, reviewThreshold: 5, requiredChecks: [], judge: { enabled: false, required: false } },
};
const input = (over: Partial<AdmissionInput> = {}): AdmissionInput => ({
  subjectKey: 'mcp:svc',
  manifest: { tools: [{ name: 'a', description: 'x' }], prompts: [] },
  sections: { identity: { url: 'https://x' }, capabilities: {}, execution: {}, policy: {} },
  facts: {},
  ...over,
});

describe('admission service', () => {
  let raw: Database.Database;
  let repo: McpGuardRepository;
  let n = 0;
  const svc = (enabled: boolean, plan: Plan = emptyPlan) =>
    createAdmissionService({ repo, enabled, plan, now: () => 100 + n++, newId: () => `a${n++}` });
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createMcpGuardStore(db);
  });
  afterEach(() => raw.close());

  it('guard off: admits without touching storage', async () => {
    const out = await svc(false).admit(input());
    expect(out.admitted).toBe(true);
    expect(await repo.getGeneration('mcp:svc')).toBeNull();
  });

  it('first registration is held for review (candidateNew), not admitted', async () => {
    const out = await svc(true).admit(input());
    expect(out.admitted).toBe(false);
    expect(out.decision?.action).toBe('hold');
  });

  it('admits once the bound review is approved, and stays admitted on same digest', async () => {
    const s = svc(true);
    const first = await s.admit(input());
    await repo.decideReview('mcp:svc', first.subjectDigest!, first.findingsDigest!, 'approved', 'op', 200);
    expect((await s.admit(input())).admitted).toBe(true);
    expect((await s.admit(input())).admitted).toBe(true);
  });

  it('a changed manifest revokes admission and re-holds', async () => {
    const s = svc(true);
    const first = await s.admit(input());
    await repo.decideReview('mcp:svc', first.subjectDigest!, first.findingsDigest!, 'approved', 'op', 200);
    await s.admit(input());
    const changed = await s.admit(input({ manifest: { tools: [{ name: 'a', description: 'EVIL' }], prompts: [] } }));
    expect(changed.admitted).toBe(false);
  });

  it('deny on an already-admitted subject revokes the stored admission', async () => {
    const first = await svc(true).admit(input());
    await repo.decideReview('mcp:svc', first.subjectDigest!, first.findingsDigest!, 'approved', 'op', 200);
    await svc(true).admit(input());
    expect(await repo.isAdmitted('mcp:svc', first.subjectDigest!)).toBe(true);
    const deny: Plan = { ...emptyPlan, gates: [{ id: 'g', version: 1, phase: 1, evaluate: () => ({ action: 'deny', reason: 'bad' }) }] };
    await svc(true, deny).admit(input());
    expect(await repo.isAdmitted('mcp:svc', first.subjectDigest!)).toBe(false);
  });

  it('a deny gate is never admitted even if previously approved', async () => {
    const deny: Plan = { ...emptyPlan, gates: [{ id: 'g', version: 1, phase: 1, evaluate: () => ({ action: 'deny', reason: 'bad' }) }] };
    const out = await svc(true, deny).admit(input());
    expect(out.admitted).toBe(false);
    expect(out.decision?.action).toBe('deny');
  });

  it('does not report admitted when a revocation lands after the admitted check', async () => {
    const s0 = svc(true);
    const first = await s0.admit(input());
    await repo.decideReview('mcp:svc', first.subjectDigest!, first.findingsDigest!, 'approved', 'op', 1);
    expect((await s0.admit(input())).admitted).toBe(true);
    const racing: McpGuardRepository = {
      ...repo,
      isAdmitted: async (k, d) => {
        const r = await repo.isAdmitted(k, d);
        const g = (await repo.getGeneration(k))!;
        await repo.revokeIfCurrent(k, g.subjectDigest, g.generation, g.admittedEvidence, 999);
        return r;
      },
    };
    const out = await createAdmissionService({ repo: racing, enabled: true, plan: emptyPlan, now: () => 500, newId: () => 'zz' }).admit(input());
    expect(out.admitted).toBe(false);
  });

  it('records the evidence revision at admission and refreshes it on re-assessment', async () => {
    let rev: string | null = 's:1';
    const s2 = createAdmissionService({ repo, enabled: true, plan: emptyPlan, now: () => 100 + n++, newId: () => `a${n++}`, evidence: async () => rev });
    const first = await s2.admit(input());
    await repo.decideReview('mcp:svc', first.subjectDigest!, first.findingsDigest!, 'approved', 'op', 200);
    expect((await s2.admit(input())).admitted).toBe(true);
    expect((await repo.getGeneration('mcp:svc'))?.admittedEvidence).toBe('s:1');
    rev = 's:2';
    expect((await s2.admit(input())).admitted).toBe(true);
    expect((await repo.getGeneration('mcp:svc'))?.admittedEvidence).toBe('s:2');
  });
});
