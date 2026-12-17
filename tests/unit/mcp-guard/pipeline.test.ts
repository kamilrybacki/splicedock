import { describe, expect, it } from 'vitest';
import type {
  CheckDescriptor,
  GateDescriptor,
  Policy,
  Registry,
  Signal,
} from '../../../src/contracts/internal/mcp-guard/pipeline.js';
import { compilePlan, PlanError } from '../../../src/services/mcp-guard/plan.js';
import { evaluateChecks } from '../../../src/services/mcp-guard/checks.js';
import { summarize } from '../../../src/services/mcp-guard/summarize.js';
import { planJudge } from '../../../src/services/mcp-guard/judge-plan.js';
import { evaluateGates, mergeConstraints } from '../../../src/services/mcp-guard/gates.js';
import { reduceDecision } from '../../../src/services/mcp-guard/decision.js';

const policy: Policy = {
  weights: { a: 3, b: 2, c: 4 },
  categoryCaps: { net: 5, pkg: 5 },
  reviewThreshold: 5,
  requiredChecks: ['req'],
  judge: { enabled: true, required: false },
};
const sig = (over: Partial<Signal> & { kind: string; group: string }): Signal => ({
  category: 'net',
  evidenceIds: [`e-${over.group}`],
  ...over,
});
const check = (id: string, signals: Signal[], over: Partial<CheckDescriptor> = {}): CheckDescriptor => ({
  id,
  version: 1,
  phase: 1,
  required: false,
  run: () => ({ coverage: 'complete', signals }),
  ...over,
});
const reqCheck = check('req', [], { required: true });
const reg = (checks: CheckDescriptor[], gates: GateDescriptor[] = []): Registry => ({ checks, gates });

describe('compilePlan', () => {
  it('rejects duplicate ids, unknown required checks and bad versions', () => {
    expect(() => compilePlan(policy, reg([reqCheck, reqCheck]))).toThrow(PlanError);
    expect(() => compilePlan(policy, reg([check('other', [])]))).toThrow(PlanError);
    expect(() => compilePlan(policy, reg([reqCheck, check('x', [], { version: 0 })]))).toThrow(PlanError);
  });
  it('sorts by phase then id regardless of registration order', () => {
    const a = check('a', [], { phase: 2 });
    const b = check('b', [], { phase: 1 });
    const p1 = compilePlan(policy, reg([reqCheck, a, b]));
    const p2 = compilePlan(policy, reg([b, a, reqCheck]));
    expect(p1.checks.map(c => c.id)).toEqual(p2.checks.map(c => c.id));
    expect(p1.checks.map(c => c.id)).toEqual(['b', 'req', 'a']);
  });
});

describe('evaluateChecks', () => {
  it('gives each check an independent frozen projection', () => {
    const seen: unknown[] = [];
    const spy = (id: string): CheckDescriptor =>
      check(id, [], {
        run: f => {
          seen.push(f);
          expect(() => {
            (f as Record<string, unknown>).x = 1;
          }).toThrow();
          return { coverage: 'complete', signals: [] };
        },
      });
    const plan = compilePlan(policy, reg([reqCheck, spy('s1'), spy('s2')]));
    evaluateChecks(plan, { v: 1 });
    expect(seen[0]).not.toBe(seen[1]);
  });
  it('records a throwing check as failed coverage', () => {
    const bad = check('bad', [], {
      run: () => {
        throw new Error('boom');
      },
    });
    const r = evaluateChecks(compilePlan(policy, reg([reqCheck, bad])), {});
    expect(r.coverage.bad).toBe('failed');
    expect(r.coverage.req).toBe('complete');
  });
  it('is invariant to registration order', () => {
    const c1 = check('c1', [sig({ kind: 'a', group: 'g1' })]);
    const c2 = check('c2', [sig({ kind: 'b', group: 'g2', category: 'pkg' })]);
    const r1 = evaluateChecks(compilePlan(policy, reg([reqCheck, c1, c2])), {});
    const r2 = evaluateChecks(compilePlan(policy, reg([c2, c1, reqCheck])), {});
    expect(JSON.stringify(r1)).toBe(JSON.stringify(r2));
  });
});

describe('summarize', () => {
  it('counts duplicate reports of one group once, with the strongest weight', () => {
    const s = summarize(
      [sig({ kind: 'a', group: 'g' }), sig({ kind: 'a', group: 'g' }), sig({ kind: 'b', group: 'g' })],
      policy,
    );
    expect(s.score).toBe(3);
    expect(s.contributions).toHaveLength(1);
    expect(s.contributions[0].evidenceIds).toEqual(['e-g']);
  });
  it('caps per category then sums the capped totals', () => {
    const s = summarize(
      [
        sig({ kind: 'c', group: 'g1' }),
        sig({ kind: 'c', group: 'g2' }),
        sig({ kind: 'c', group: 'g3', category: 'pkg' }),
      ],
      policy,
    );
    expect(s.categoryTotals).toEqual({ net: 5, pkg: 4 });
    expect(s.score).toBe(9);
  });
  it('triggers review exactly at the threshold, not below', () => {
    expect(summarize([sig({ kind: 'a', group: 'g1' }), sig({ kind: 'b', group: 'g2', category: 'pkg' })], policy).riskReview).toBe(true);
    expect(summarize([sig({ kind: 'a', group: 'g1' }), sig({ kind: 'b', group: 'g2', category: 'pkg' })], { ...policy, reviewThreshold: 6 }).riskReview).toBe(false);
    expect(summarize([sig({ kind: 'a', group: 'g1' })], policy).riskReview).toBe(false);
  });
  it('matches the ADR calibration example (3 + 3 duplicate + 2 other = 5)', () => {
    const s = summarize(
      [sig({ kind: 'a', group: 'g' }), sig({ kind: 'a', group: 'g' }), sig({ kind: 'b', group: 'h', category: 'pkg' })],
      policy,
    );
    expect(s.score).toBe(5);
    expect(s.riskReview).toBe(true);
  });
  it('recomputes from active claims after withdrawal', () => {
    const all = [sig({ kind: 'a', group: 'g1' }), sig({ kind: 'b', group: 'g2', category: 'pkg' })];
    expect(summarize(all.slice(0, 1), policy).riskReview).toBe(false);
  });
  it('unknown kinds weigh zero; critical/review groups are tracked separately', () => {
    const s = summarize(
      [sig({ kind: 'zzz', group: 'g1', critical: true }), sig({ kind: 'yyy', group: 'g2', review: true })],
      policy,
    );
    expect(s.score).toBe(0);
    expect(s.criticalGroups).toEqual(['g1']);
    expect(s.reviewGroups).toEqual(['g2']);
  });
  it('counts distinct groups per kind', () => {
    const s = summarize([sig({ kind: 'a', group: 'g1' }), sig({ kind: 'a', group: 'g2' })], policy);
    expect(s.counts.a).toBe(2);
  });
});

describe('planJudge', () => {
  const clean = summarize([], policy);
  it('skips when disabled or already dangerous', () => {
    expect(planJudge(clean, { ...policy, judge: { enabled: false, required: false } }).request).toBe(false);
    expect(planJudge(summarize([sig({ kind: 'a', group: 'g', critical: true })], policy), policy).request).toBe(false);
  });
  it('requests evidence for an otherwise clean subject', () => {
    expect(planJudge(clean, policy).request).toBe(true);
  });
});

describe('gates and decision', () => {
  const plan = compilePlan(policy, reg([reqCheck]));
  const okCov = { req: 'complete' as const };
  const none = { state: 'none' as const, matches: false, candidateNew: false };
  const decide = (signals: Signal[], over: { cov?: Record<string, 'complete' | 'missing' | 'failed'>; judge?: Parameters<typeof evaluateGates>[1]['judge']; review?: Parameters<typeof reduceDecision>[1] } = {}) => {
    const summary = summarize(signals, policy);
    const cs = evaluateGates(plan, { summary, coverage: over.cov ?? okCov, judge: over.judge ?? { status: 'disabled' } });
    return reduceDecision(cs, over.review ?? none, summary);
  };

  it('critical finding denies and quarantines; skips scoring', () => {
    const d = decide([sig({ kind: 'a', group: 'g', critical: true })]);
    expect(d).toMatchObject({ action: 'deny', verdict: 'dangerous', quarantine: true });
  });
  it('critical precedence over an approved review', () => {
    const d = decide([sig({ kind: 'a', group: 'g', critical: true })], { review: { state: 'approved', matches: true, candidateNew: false } });
    expect(d.action).toBe('deny');
  });
  it('missing required coverage holds', () => {
    expect(decide([], { cov: { req: 'missing' } }).action).toBe('hold');
    expect(decide([], { cov: { req: 'failed' } }).action).toBe('hold');
    expect(decide([], { cov: {} }).action).toBe('hold');
  });
  it('clean + complete admits', () => {
    expect(decide([])).toMatchObject({ action: 'admit', verdict: 'clean' });
  });
  it('review finding is a suspicious floor regardless of score', () => {
    const d = decide([sig({ kind: 'zzz', group: 'g', review: true })]);
    expect(d).toMatchObject({ action: 'hold', verdict: 'suspicious' });
    const ok = decide([sig({ kind: 'zzz', group: 'g', review: true })], { review: { state: 'approved', matches: true, candidateNew: false } });
    expect(ok.action).toBe('admit');
  });
  it('stale approval does not admit; rejection denies', () => {
    const s = [sig({ kind: 'zzz', group: 'g', review: true })];
    expect(decide(s, { review: { state: 'approved', matches: false, candidateNew: false } }).action).toBe('hold');
    expect(decide(s, { review: { state: 'rejected', matches: true, candidateNew: false } }).action).toBe('deny');
  });
  it('first registration holds until approved', () => {
    expect(decide([], { review: { state: 'none', matches: false, candidateNew: true } }).action).toBe('hold');
    expect(decide([], { review: { state: 'approved', matches: true, candidateNew: true } }).action).toBe('admit');
  });
  it('score-only risk-review asks for review but never denies', () => {
    const d = decide([sig({ kind: 'a', group: 'g1' }), sig({ kind: 'b', group: 'g2', category: 'pkg' })]);
    expect(d).toMatchObject({ action: 'hold', verdict: 'suspicious' });
  });
  it('judge can only add review: ok+review raises clean to suspicious; failures never clear', () => {
    expect(decide([], { judge: { status: 'ok', review: true, evidenceIds: ['e'] } }).verdict).toBe('suspicious');
    expect(decide([], { judge: { status: 'ok', review: false, evidenceIds: [] } }).action).toBe('admit');
    expect(decide([], { judge: { status: 'invalid' } }).action).toBe('admit');
    expect(decide([sig({ kind: 'zzz', group: 'g', review: true })], { judge: { status: 'unavailable' } }).action).toBe('hold');
  });
  it('a required judge that is unavailable/invalid holds', () => {
    const p = compilePlan({ ...policy, judge: { enabled: true, required: true } }, reg([reqCheck]));
    for (const status of ['unavailable', 'invalid', 'disabled'] as const) {
      const cs = evaluateGates(p, { summary: summarize([], policy), coverage: okCov, judge: { status } });
      expect(reduceDecision(cs, none, summarize([], policy)).action).toBe('hold');
    }
  });
  it('adding a check and a gate needs no evaluator change; extra review cannot weaken denial', () => {
    const extra: GateDescriptor = { id: 'x', version: 1, phase: 1, evaluate: () => ({ action: 'review', reason: 'verify-origin' }) };
    const p = compilePlan(policy, reg([reqCheck, check('u', [sig({ kind: 'zzz', group: 'g', critical: true })])], [extra]));
    const r = evaluateChecks(p, {});
    const summary = summarize(r.signals, policy);
    const cs = evaluateGates(p, { summary, coverage: r.coverage, judge: { status: 'disabled' } });
    expect(reduceDecision(cs, none, summary).action).toBe('deny');
  });
  it('merge is a stable union: duplicate constraints collapse and order is canonical', () => {
    const a = { action: 'review' as const, reason: 'r' };
    const b = { action: 'deny' as const, reason: 'd' };
    expect(mergeConstraints([a, b, a])).toEqual(mergeConstraints([b, a]));
    expect(mergeConstraints([a, b, a])).toHaveLength(2);
  });
  it('is deterministic over frozen fixtures', () => {
    const s = [sig({ kind: 'a', group: 'g1' }), sig({ kind: 'b', group: 'g2', category: 'pkg' })];
    expect(JSON.stringify(decide(s))).toBe(JSON.stringify(decide([...s].reverse())));
  });
});
