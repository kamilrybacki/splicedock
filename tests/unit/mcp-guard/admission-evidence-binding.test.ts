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
