import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';
import { createAdmissionService } from '../../../src/services/mcp-guard/admission.js';
import { buildDefaultPlan } from '../../../src/services/mcp-guard/defaults.js';

const manifest = { tools: [{ name: 'a', description: 'x' }], prompts: [] };
const input = {
  subjectKey: 'mcp_proxy:svc', manifest,
  sections: { identity: { url: 'https://x' }, capabilities: {}, execution: {}, policy: {} },
  facts: { manifest } as never,
};

describe('admission binds the evidence it evaluated', () => {
  let raw: Database.Database;
  let repo: McpGuardRepository;
  let n = 0;
  let rev = 1;
  let bound: Array<string | null | undefined> = [];
  const svc = (publishDuringEvaluation: boolean) => createAdmissionService({
    repo: {
      ...repo,
      admitIfCurrent: async (k, d, g, id, now, ev) => { bound.push(ev); return repo.admitIfCurrent(k, d, g, id, now, ev); },
      refreshEvidence: async (k, d, g, ev) => { bound.push(ev); return repo.refreshEvidence(k, d, g, ev); },
    },
    enabled: true, plan: buildDefaultPlan({ requireIndicatorSnapshot: true }),
    now: () => 100 + n++, newId: () => `a${n++}`,
    evidence: async () => `urlhaus:hosts@${rev}`,
    extraFacts: async () => {
      // The verdict is computed against the revision current right now...
      const facts = { indicatorSnapshot: { current: true }, indicatorMatches: { complete: true, matches: [] } };
      // ...and a newer one lands before the admission is bound.
      if (publishDuringEvaluation) rev += 1;
      return facts;
    },
  });
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createMcpGuardStore(db);
    rev = 1; bound = [];
  });
  afterEach(() => raw.close());

  it('never binds a revision newer than the one its verdict was computed against', async () => {
    const first = await svc(false).admit(input);
    await repo.decideReview(input.subjectKey, first.subjectDigest!, first.findingsDigest!, 'approved', 'op', 200);
    bound = [];
    const out = await svc(true).admit(input);
    expect(out.admitted).toBe(true);
    // rev 2 arrived mid-evaluation; the admission must carry rev 1 so the call guard re-assesses it.
    expect(bound).toEqual(['urlhaus:hosts@1']);
  });
});

describe('admission uses one captured evidence scope', () => {
  it('takes the token and the facts from capture() and never from the independent suppliers', async () => {
    const raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    const repo = createMcpGuardStore(db);
    let bound: unknown;
    let n = 0;
    const evidence = async () => 'independent@9';
    const extraFacts = async () => ({});
    const capture = async () => ({
      evidence: 'captured@1',
      extraFacts: async () => ({ indicatorSnapshot: { current: true }, indicatorMatches: { complete: true, matches: [] } }),
    });
    const svc = createAdmissionService({
      repo: { ...repo, admitIfCurrent: async (k, d, g, id, now, ev) => { bound = ev; return repo.admitIfCurrent(k, d, g, id, now, ev); } },
      enabled: true, plan: buildDefaultPlan({ requireIndicatorSnapshot: true }),
      now: () => 100 + n++, newId: () => `b${n++}`,
      evidence, extraFacts, capture,
    });
    const first = await svc.admit(input);
    await repo.decideReview(input.subjectKey, first.subjectDigest!, first.findingsDigest!, 'approved', 'op', 200);
    const out = await svc.admit(input);
    expect(out.admitted).toBe(true);
    expect(bound).toBe('captured@1');
    raw.close();
  });
});

describe('a stale assessment cannot revoke a newer admission', () => {
  const clean = { indicatorSnapshot: { current: true }, indicatorMatches: { complete: true, matches: [] } };

  it('leaves the fresher admission bound when an older, paused assessment resumes with a failing verdict', async () => {
    const raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    const repo = createMcpGuardStore(db);
    let n = 0;
    let release!: () => void;
    const paused = new Promise<void>((r) => { release = r; });
    let started!: () => void;
    const reachedGate = new Promise<void>((r) => { started = r; });
    // 1st and 2nd admit bind rev 1 (review, then admission). The 3rd is the stale one: it pins
    // rev 1 but its facts (no snapshot) fail, and it stays parked on the gate until the 4th has
    // bound the newer rev 2.
    const captures = [
      async () => ({ evidence: 'urlhaus@1', extraFacts: async () => clean }),
      async () => ({ evidence: 'urlhaus@1', extraFacts: async () => clean }),
      async () => ({ evidence: 'urlhaus@1', extraFacts: async () => { started(); await paused; return {}; } }),
      async () => ({ evidence: 'urlhaus@2', extraFacts: async () => clean }),
    ];
    let c = 0;
    const svc = createAdmissionService({
      repo, enabled: true, plan: buildDefaultPlan({ requireIndicatorSnapshot: true }),
      now: () => 100 + n++, newId: () => `s${n++}`,
      capture: () => captures[c++]!(),
    });
    const first = await svc.admit(input);
    await repo.decideReview(input.subjectKey, first.subjectDigest!, first.findingsDigest!, 'approved', 'op', 200);
    expect((await svc.admit(input)).admitted).toBe(true);
    expect((await repo.getGeneration(input.subjectKey))?.admittedEvidence).toBe('urlhaus@1');

    const stale = svc.admit(input);            // 3rd capture: parks on the gate
    await reachedGate;
    const fresh = await svc.admit(input);      // 4th capture: binds the newer revision
    expect(fresh.admitted).toBe(true);
    release();
    const staleOut = await stale;
    expect(staleOut.admitted).toBe(false);

    const row = await repo.getGeneration(input.subjectKey);
    expect(row?.admittedGeneration).toBe(row?.generation);
    expect(row?.admittedEvidence).toBe('urlhaus@2');
    expect(await repo.isAdmitted(input.subjectKey, fresh.subjectDigest!)).toBe(true);
    raw.close();
  });

  it('still revokes when nothing newer was bound since the assessment started', async () => {
    const raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    const repo = createMcpGuardStore(db);
    let n = 0;
    const captures = [
      async () => ({ evidence: 'urlhaus@1', extraFacts: async () => clean }),
      async () => ({ evidence: 'urlhaus@1', extraFacts: async () => clean }),
      async () => ({ evidence: 'urlhaus@2', extraFacts: async () => ({}) }),
    ];
    let c = 0;
    const svc = createAdmissionService({
      repo, enabled: true, plan: buildDefaultPlan({ requireIndicatorSnapshot: true }),
      now: () => 100 + n++, newId: () => `r${n++}`,
      capture: () => captures[c++]!(),
    });
    const first = await svc.admit(input);
    await repo.decideReview(input.subjectKey, first.subjectDigest!, first.findingsDigest!, 'approved', 'op', 200);
    expect((await svc.admit(input)).admitted).toBe(true);
    const out = await svc.admit(input);
    expect(out.admitted).toBe(false);
    expect(await repo.isAdmitted(input.subjectKey, out.subjectDigest!)).toBe(false);
    raw.close();
  });
});

describe('an assessment that loses the race to a newer one', () => {
  const clean = { indicatorSnapshot: { current: true }, indicatorMatches: { complete: true, matches: [] } };
  const dirty = { indicatorSnapshot: { current: true }, indicatorMatches: { complete: true, matches: [{ indicator: 'x', source: 'urlhaus:hosts' }] } };

  /** Admit once, then let a later-started assessment (another replica) finish before an earlier one. */
  async function race(laterFacts: typeof clean | typeof dirty) {
    const raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    const repo = createMcpGuardStore(db);
    let n = 0;
    const svc = (extraFacts: () => Promise<typeof clean | typeof dirty>) => createAdmissionService({
      repo, enabled: true, plan: buildDefaultPlan({ requireIndicatorSnapshot: true }),
      now: () => 100 + n++, newId: () => `r${n++}`, evidence: async () => 'urlhaus:hosts@1', extraFacts,
    });
    const first = await svc(async () => clean).admit(input);
    await repo.decideReview(input.subjectKey, first.subjectDigest!, first.findingsDigest!, 'approved', 'op', 200);
    expect((await svc(async () => clean).admit(input)).admitted).toBe(true);
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    let parked!: () => void;
    const reached = new Promise<void>(r => { parked = r; });
    const earlier = svc(async () => { parked(); await gate; return clean; }).admit(input);
    await reached;
    const later = await svc(async () => laterFacts).admit(input);
    release();
    const outcome = await earlier;
    raw.close();
    return { earlier: outcome, later };
  }

  it('reports admitted while the newer one kept the subject admitted, so its tools stay listed', async () => {
    const { earlier, later } = await race(clean);
    expect(later.admitted).toBe(true);
    expect(earlier.admitted).toBe(true);
  });

  it('stays unadmitted when the newer one held the subject', async () => {
    const { earlier, later } = await race(dirty);
    expect(later.admitted).toBe(false);
    expect(earlier.admitted).toBe(false);
  });

  /** Two replicas check a subject right after its approval; the one that started first ends first. */
  async function firstAdmission(laterFacts: typeof clean | typeof dirty | 'never') {
    const raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    const repo = createMcpGuardStore(db);
    let n = 0;
    const pauses: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const svc = (extraFacts: () => Promise<typeof clean | typeof dirty>) => createAdmissionService({
      repo, enabled: true, plan: buildDefaultPlan({ requireIndicatorSnapshot: true }),
      now: () => 100 + n++, newId: () => `f${n++}`, evidence: async () => 'urlhaus:hosts@1', extraFacts,
      pause: async ms => { pauses.push(ms); if (pauses.length === 2 && laterFacts !== 'never') { release(); await later; } },
    });
    const first = await svc(async () => clean).admit(input);
    await repo.decideReview(input.subjectKey, first.subjectDigest!, first.findingsDigest!, 'approved', 'op', 200);
    let later: Promise<{ admitted: boolean }> | undefined;
    const earlier = await svc(async () => {
      let parked!: () => void;
      const reached = new Promise<void>(r => { parked = r; });
      later = svc(async () => { parked(); await gate; return laterFacts === dirty ? dirty : clean; }).admit(input);
      await reached;
      return clean;
    }).admit(input);
    if (laterFacts === 'never') { release(); await later; }
    raw.close();
    return { earlier: earlier.admitted, later: (await later!).admitted, pauses };
  }

  it('waits for the newer one when the subject is not admitted yet, and reports its verdict', async () => {
    expect(await firstAdmission(clean)).toEqual({ earlier: true, later: true, pauses: [25, 50] });
    expect(await firstAdmission(dirty)).toEqual({ earlier: false, later: false, pauses: [25, 50] });
  });

  it('gives up after a while when the newer one never decides', async () => {
    const { earlier, pauses } = await firstAdmission('never');
    expect(earlier).toBe(false);
    expect(pauses).toHaveLength(10);
    expect(pauses.reduce((sum, ms) => sum + ms, 0)).toBeLessThan(20_000);
  });
});
