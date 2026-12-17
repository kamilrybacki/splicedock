import type { Constraint, ConstraintAction, GateContext, Plan } from '../../contracts/internal/mcp-guard/pipeline.js';

const RANK: Record<ConstraintAction, number> = { deny: 0, hold: 1, review: 2 };

/** Stable union: duplicates collapse, order is canonical (action rank, then reason). */
export function mergeConstraints(constraints: readonly Constraint[]): Constraint[] {
  const unique = new Map<string, Constraint>();
  for (const c of constraints) unique.set(`${c.action}\u0000${c.reason}`, c);
  return [...unique.values()].sort(
    (a, b) => RANK[a.action] - RANK[b.action] || (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0),
  );
}

function builtinConstraints(plan: Plan, ctx: GateContext): Constraint[] {
  const out: Constraint[] = [];
  if (ctx.summary.criticalGroups.length > 0) out.push({ action: 'deny', reason: 'critical-finding' });
  for (const id of plan.policy.requiredChecks) {
    if (ctx.coverage[id] !== 'complete') out.push({ action: 'hold', reason: `required-coverage:${id}` });
  }
  if (plan.policy.judge.enabled && plan.policy.judge.required && ctx.judge.status !== 'ok') {
    out.push({ action: 'hold', reason: 'judge-required' });
  }
  if (ctx.summary.reviewGroups.length > 0) out.push({ action: 'review', reason: 'review-finding' });
  if (ctx.summary.riskReview) out.push({ action: 'review', reason: 'risk-score' });
  if (ctx.judge.status === 'ok' && ctx.judge.review) out.push({ action: 'review', reason: 'judge-review' });
  return out;
}

export function evaluateGates(plan: Plan, ctx: GateContext): Constraint[] {
  const custom: Constraint[] = [];
  for (const gate of plan.gates) {
    const c = gate.evaluate(ctx);
    if (c) custom.push(c);
  }
  return mergeConstraints([...builtinConstraints(plan, ctx), ...custom]);
}
