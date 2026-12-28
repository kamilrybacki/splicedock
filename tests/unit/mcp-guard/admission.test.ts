import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';
import { createAdmissionService, type AdmissionInput } from '../../../src/services/mcp-guard/admission.js';
import type { Plan } from '../../../src/contracts/internal/mcp-guard/pipeline.js';
import { buildPolicyPlan } from '../../../src/services/mcp-guard/policy/index.js';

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

  it('says in a new review what to read first, which changes neither the decision nor the digest', async () => {
    const passage = { tool: 'a', passage: 'x', marked: true };
    const with_ = (readFirst: () => Promise<readonly (typeof passage)[]>) =>
      createAdmissionService({ repo, enabled: true, plan: emptyPlan, now: () => 100 + n++, newId: () => `a${n++}`, readFirst });
    const plain = await svc(true).admit(input());
    const findings = async (): Promise<unknown> => JSON.parse((await repo.getReview('mcp:svc', plain.subjectDigest!, plain.findingsDigest!))?.findingsJson ?? '{}');
    expect(await findings()).not.toHaveProperty('readFirst');

    const other = input({ subjectKey: 'mcp:other' });
    const first = await with_(async () => [passage]).admit(other);
    expect(first).toMatchObject({ admitted: false, findingsDigest: plain.findingsDigest });
    const row = await repo.getReview('mcp:other', first.subjectDigest!, first.findingsDigest!);
    expect(JSON.parse(row?.findingsJson ?? '{}')).toMatchObject({ readFirst: [passage] });
    // The review keeps its text, so the next look at the same server doesn't read it again.
    let again = 0;
    expect((await with_(async () => { again++; return []; }).admit(other)).admitted).toBe(false);
    expect(again).toBe(0);
    expect((await repo.getReview('mcp:other', first.subjectDigest!, first.findingsDigest!))?.findingsJson).toBe(row?.findingsJson);

    // A review opens without it, too, and nobody is asked when there is none to open.
    const broken = with_(async () => { throw new Error('hooks_timeout'); });
    const third = await broken.admit(input({ subjectKey: 'mcp:third' }));
    expect(third.decision?.action).toBe('hold');
    await repo.decideReview('mcp:third', third.subjectDigest!, third.findingsDigest!, 'approved', 'op', 200);
    let asked = 0;
    expect((await with_(async () => { asked++; return []; }).admit(input({ subjectKey: 'mcp:third' }))).admitted).toBe(true);
    expect(asked).toBe(0);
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
        // A newer assessment starts and its hold lands between this one's read and its write.
        const g = await repo.advanceGeneration(k, (await repo.getGeneration(k))!.subjectDigest, 998);
        await repo.revokeIfCurrent(k, g.subjectDigest, g.assessmentSeq, 999);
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

  it('resolves the policy on each admission and keeps judge reasons out of approval bindings', async () => {
    const criteria = [{ id: 'mismatch', name: 'Mismatch', prompt: 'Check the declared purpose', severity: 'medium', enabled: true }] as const;
    const candidate = input({ facts: { manifest: { tools: [{ name: 'a', description: 'x' }] } } });
    let plan = buildPolicyPlan({});
    let reason = 'first explanation';
    let criterion = 'mismatch';
    const service = createAdmissionService({
      repo, enabled: true, plan: async () => plan, now: () => 100 + n++, newId: () => `judge-${n++}`,
      judge: async () => [{ tool: 'a', criterion, reason }],
    });
    const first = await service.admit(candidate);
    await repo.decideReview(candidate.subjectKey, first.subjectDigest!, first.findingsDigest!, 'approved', 'op', 200);
    expect((await service.admit(candidate)).admitted).toBe(true);
    plan = buildPolicyPlan({ judge: { enabled: true, required: false, criteria } });
    const flagged = await service.admit(candidate);
    expect(flagged.admitted).toBe(false);
    expect(flagged.findingsDigest).not.toBe(first.findingsDigest);
    const audit = JSON.parse((await repo.listRecentAssessments(1))[0].findingsJson);
    expect(audit).toMatchObject({ policyRevision: plan.revision, signals: [{ kind: 'judge:mismatch', evidenceIds: ['tool:a'] }] });
    await repo.decideReview(candidate.subjectKey, flagged.subjectDigest!, flagged.findingsDigest!, 'approved', 'op', 210);
    reason = 'another explanation';
    expect(await service.admit(candidate)).toMatchObject({ findingsDigest: flagged.findingsDigest, admitted: true });
    criterion = 'another-criterion';
    expect((await service.admit(candidate)).admitted).toBe(false);
  });

  it('holds on a required judge outage and safely falls back if the plan supplier rejects', async () => {
    const pending = input({ facts: { manifest: { tools: [{ name: 'a' }] } } });
    const criteria = [{ id: 'test', name: 'Test', prompt: 'Check the purpose', severity: 'low', enabled: true }] as const;
    const service = createAdmissionService({
      repo, enabled: true, now: () => 100 + n++, newId: () => `outage-${n++}`,
      plan: async () => buildPolicyPlan({ judge: { enabled: true, required: true, criteria } }),
      judge: async () => { throw new Error('test outage'); },
    });
    const result = await service.admit(pending);
    expect(result.decision?.reasons).toContain('hold:judge-required');
    expect(JSON.parse((await repo.listRecentAssessments(1))[0].findingsJson)).toMatchObject({ signals: [], judgeStatus: 'unavailable' });

    const fallback = createAdmissionService({
      repo, enabled: true, now: () => 100 + n++, newId: () => `fallback-${n++}`,
      plan: async () => { throw new Error('test outage'); }, fallbackPlan: buildPolicyPlan({}),
    });
    expect((await fallback.admit(pending)).findingsDigest).toBe(result.findingsDigest);
  });

  describe('assessments that overlap: the one that started last wins, whatever the finish order', () => {
    const denyPlan: Plan = { ...emptyPlan, gates: [{ id: 'g', version: 1, phase: 1, evaluate: () => ({ action: 'deny', reason: 'bad' }) }] };
    /** An admission service that parks right after its verdict is computed (the sequence is already taken). */
    const gated = (plan: Plan, inp: AdmissionInput = input()) => {
      let reach!: () => void;
      let release!: () => void;
      const reached = new Promise<void>(r => { reach = r; });
      const released = new Promise<void>(r => { release = r; });
      const gatedRepo: McpGuardRepository = {
        ...repo,
        insertAssessment: async a => { await repo.insertAssessment(a); reach(); await released; },
      };
      const service = createAdmissionService({ repo: gatedRepo, enabled: true, plan, now: () => 100 + n++, newId: () => `g${n++}` });
      return { admit: () => service.admit(inp), reached, release };
    };
    const admitted = async () => {
      const s = svc(true);
      const first = await s.admit(input());
      await repo.decideReview('mcp:svc', first.subjectDigest!, first.findingsDigest!, 'approved', 'op', 50);
      expect((await s.admit(input())).admitted).toBe(true);
      return first.subjectDigest!;
    };

    const moved = input({ sections: { identity: { url: 'https://moved' }, capabilities: {}, execution: {}, policy: {} } });
    const signalling = (kind: string): Plan => ({
      ...emptyPlan,
      checks: [{ id: 'c', version: 1, phase: 1, required: false, run: () => ({ coverage: 'complete', signals: [{ kind, category: 'x', group: kind, evidenceIds: [] }] }) }],
    });

    it('a stale allow cannot admit after the subject went A -> B -> A while the newest hold is still pending (ABA)', async () => {
      const digest = await admitted();
      const stale = gated(emptyPlan); // started on A, parked with an allow
      const staleRun = stale.admit();
      await stale.reached;
      const mid = gated(emptyPlan, moved); // B, started and not applied either
      const midRun = mid.admit();
      await mid.reached;
      const newest = gated(denyPlan); // A again, its hold has not landed
      const newestRun = newest.admit();
      await newest.reached;
      stale.release();
      expect((await staleRun).admitted).toBe(false);
      expect(await repo.isAdmitted('mcp:svc', digest)).toBe(false);
      mid.release();
      await midRun;
      newest.release();
      expect((await newestRun).admitted).toBe(false);
      expect(await repo.isAdmitted('mcp:svc', digest)).toBe(false);
    });

    it('a stale hold does not supersede the winning hold\'s pending review', async () => {
      const older = gated(signalling('old-finding'));
      const olderRun = older.admit();
      await older.reached;
      const winner = await svc(true, signalling('new-finding')).admit(input()); // newer hold, opens its review first
      expect(winner.decision?.action).toBe('hold');
      older.release();
      expect((await olderRun).admitted).toBe(false);
      expect((await repo.getReview('mcp:svc', winner.subjectDigest!, winner.findingsDigest!))?.status).toBe('pending');
      expect((await repo.listReviews('pending')).length).toBe(1);
    });

    it('a hold is still recorded when opening its review fails, and an older allow stays blocked', async () => {
      const digest = await admitted();
      await svc(true, denyPlan).admit(input()); // revoked; the earlier review stays approved
      const older = gated(emptyPlan);
      const olderRun = older.admit();
      await older.reached;
      const failing: McpGuardRepository = { ...repo, openReviewIfLatest: async () => { throw new Error('review store down'); } };
      const newer = createAdmissionService({ repo: failing, enabled: true, plan: signalling('fresh'), now: () => 100 + n++, newId: () => `f${n++}` });
      await expect(newer.admit(input())).rejects.toThrow('review store down');
      expect((await repo.getGeneration('mcp:svc'))?.appliedSeq).toBe((await repo.getGeneration('mcp:svc'))?.assessmentSeq);
      older.release();
      expect((await olderRun).admitted).toBe(false);
      expect(await repo.isAdmitted('mcp:svc', digest)).toBe(false);
    });

    it('a deny is still recorded when the audit write fails', async () => {
      const digest = await admitted();
      const failing: McpGuardRepository = { ...repo, insertAssessment: async () => { throw new Error('audit store down'); } };
      const broken = createAdmissionService({ repo: failing, enabled: true, plan: denyPlan, now: () => 100 + n++, newId: () => `g${n++}` });
      await expect(broken.admit(input())).rejects.toThrow('audit store down');
      expect(await repo.isAdmitted('mcp:svc', digest)).toBe(false);
    });

    it('an older allow finishing after a newer hold cannot re-admit (subject was admitted)', async () => {
      const digest = await admitted();
      const older = gated(emptyPlan);
      const olderRun = older.admit();
      await older.reached;
      expect((await svc(true, denyPlan).admit(input())).admitted).toBe(false); // newer hold, finishes first
      older.release();
      expect((await olderRun).admitted).toBe(false);
      expect(await repo.isAdmitted('mcp:svc', digest)).toBe(false);
    });

    it('an older allow finishing after a newer hold cannot admit (subject was not admitted yet)', async () => {
      const digest = await admitted();
      await svc(true, denyPlan).admit(input()); // revoked; the review stays approved, so an allow would admit
      expect(await repo.isAdmitted('mcp:svc', digest)).toBe(false);
      const older = gated(emptyPlan);
      const olderRun = older.admit();
      await older.reached;
      expect((await svc(true, denyPlan).admit(input())).admitted).toBe(false);
      older.release();
      expect((await olderRun).admitted).toBe(false);
      expect(await repo.isAdmitted('mcp:svc', digest)).toBe(false);
    });

    it('an older hold finishing after a newer same-evidence allow cannot revoke it', async () => {
      const digest = await admitted();
      const older = gated(denyPlan);
      const olderRun = older.admit();
      await older.reached;
      expect((await svc(true).admit(input())).admitted).toBe(true); // newer allow, finishes first
      older.release();
      expect((await olderRun).admitted).toBe(false); // its own verdict is still a hold...
      expect(await repo.isAdmitted('mcp:svc', digest)).toBe(true); // ...but it no longer touches the admission
    });

    it('an older hold that revokes first does not stop the newer allow from admitting', async () => {
      const digest = await admitted();
      const newer = gated(emptyPlan);
      // newer starts later than older: park older at its start by letting newer take its sequence first
      const olderGate = gated(denyPlan);
      const olderRun = olderGate.admit();
      await olderGate.reached; // older has its sequence
      const newerRun = newer.admit();
      await newer.reached; // newer has a later sequence
      olderGate.release();
      expect((await olderRun).admitted).toBe(false); // older hold revokes first
      expect(await repo.isAdmitted('mcp:svc', digest)).toBe(false);
      newer.release();
      expect((await newerRun).admitted).toBe(true); // the newer allow wins
      expect(await repo.isAdmitted('mcp:svc', digest)).toBe(true);
    });
  });
});
