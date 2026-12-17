import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';
import { createAdmissionService } from '../../../src/services/mcp-guard/admission.js';
import { buildDefaultPlan } from '../../../src/services/mcp-guard/defaults.js';

const manifest = { tools: [{ name: 'a', description: 'x' }], prompts: [] };
const KEY = 'mcp_proxy:svc';

describe('MCP guard audit-only mode (blocking off): warn, never auto-block', () => {
  let raw: Database.Database;
  let guard: McpGuardRepository;
  let n: number;
  let blocking: () => Promise<boolean>;

  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    guard = createMcpGuardStore(db);
    n = 0;
    blocking = async () => true;
  });
  afterEach(() => raw.close());

  const admit = (blockingDep: boolean) => createAdmissionService({
    repo: guard, enabled: true, plan: buildDefaultPlan({ requireIndicatorSnapshot: false }),
    now: () => 1_000 + n++, newId: () => `id${n++}`,
    ...(blockingDep ? { blocking: () => blocking() } : {}),
  }).admit({
    subjectKey: KEY, manifest,
    sections: { identity: { url: 'https://svc.example' }, capabilities: {}, execution: {}, policy: {} },
    facts: { manifest, subject: { hosts: [], packages: [] } } as never,
  });

  it('enforcing (default): a new subject is held and not admitted', async () => {
    const r = await admit(true);
    expect(r.admitted).toBe(false);
    expect(r.decision?.action).toBe('hold');
    expect(r.auditOverride).toBeUndefined();
  });

  it('audit-only: the would-be hold is admitted, recorded as a warning, and a review stays open', async () => {
    blocking = async () => false;
    const r = await admit(true);
    expect(r.admitted).toBe(true);
    expect(r.decision?.action).toBe('admit');
    expect(r.decision?.reasons).toContain('audit-only:would-hold');
    expect(r.auditOverride).toEqual({ wouldHave: 'hold', reasons: expect.any(Array) });
    const [latest] = await guard.listRecentAssessments(1);
    expect(latest?.action).toBe('admit');
    expect(latest?.findingsJson).toContain('audit-only:would-hold');
    expect((await guard.listReviews('pending')).length).toBe(1);
  });

  it('audit-only → enforcing: an already-admitted subject stays admitted until its manifest changes', async () => {
    blocking = async () => false;
    expect((await admit(true)).admitted).toBe(true);
    blocking = async () => true;
    const r = await admit(true);
    expect(r.admitted).toBe(true); // no sudden outage on re-enable; a changed manifest is held again
    expect(r.auditOverride).toBeUndefined();
  });

  it('an operator rejection is still honoured in audit-only mode', async () => {
    const first = await admit(true);
    await guard.decideReview(KEY, first.subjectDigest!, first.findingsDigest!, 'rejected', 'op', 2_000);
    blocking = async () => false;
    const r = await admit(true);
    expect(r.admitted).toBe(false);
    expect(r.decision?.action).toBe('deny');
    expect(r.auditOverride).toBeUndefined();
  });

  it('a throwing blocking read fails closed (enforcing)', async () => {
    blocking = async () => { throw new Error('db down'); };
    const r = await admit(true);
    expect(r.admitted).toBe(false);
    expect(r.decision?.action).toBe('hold');
  });

  it('reports the override through onAudit with identifiers only, and a throwing sink does not change the verdict', async () => {
    const events: unknown[] = [];
    const svc = createAdmissionService({
      repo: guard, enabled: true, plan: buildDefaultPlan({ requireIndicatorSnapshot: false }),
      now: () => 1_000 + n++, newId: () => `id${n++}`, blocking: async () => false,
      onAudit: (e) => { events.push(e); throw new Error('sink down'); },
    });
    const out = await svc.admit({
      subjectKey: KEY, manifest,
      sections: { identity: { url: 'https://svc.example' }, capabilities: {}, execution: {}, policy: {} },
      facts: { manifest, subject: { hosts: [], packages: [] } } as never,
    });
    expect(out.admitted).toBe(true);
    expect(events).toEqual([{ subjectKey: KEY, wouldHave: 'hold', reasons: expect.any(Array) }]);
  });

  it('a would-be DENY is admitted too, flagged audit-only:would-deny, and still opens a review', async () => {
    const base = buildDefaultPlan({ requireIndicatorSnapshot: false });
    const plan = { ...base, gates: [...base.gates, { id: 'test-deny', version: 1, phase: 99, evaluate: () => ({ action: 'deny' as const, reason: 'test-deny' }) }] };
    const svc = createAdmissionService({
      repo: guard, enabled: true, plan, now: () => 1_000 + n++, newId: () => `id${n++}`, blocking: async () => false,
    });
    const out = await svc.admit({
      subjectKey: KEY, manifest,
      sections: { identity: { url: 'https://svc.example' }, capabilities: {}, execution: {}, policy: {} },
      facts: { manifest, subject: { hosts: [], packages: [] } } as never,
    });
    expect(out.admitted).toBe(true);
    expect(out.decision?.reasons).toContain('audit-only:would-deny');
    expect(out.auditOverride?.wouldHave).toBe('deny');
    expect((await guard.listReviews('pending')).length).toBe(1);
  });
});
