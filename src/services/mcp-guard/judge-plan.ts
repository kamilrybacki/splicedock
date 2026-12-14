import type { JudgePlan, Policy, Summary } from '../../contracts/internal/mcp-guard/pipeline.js';

/** Decides whether the (optional) judge is consulted. It can only ever add review. */
export function planJudge(summary: Summary, policy: Policy): JudgePlan {
  if (!policy.judge.enabled) return { request: false, reason: 'disabled' };
  if (summary.criticalGroups.length > 0) return { request: false, reason: 'already-dangerous' };
  const evidenceIds = [...new Set(summary.contributions.flatMap(c => c.evidenceIds))].sort();
  return { request: true, evidenceIds };
}
