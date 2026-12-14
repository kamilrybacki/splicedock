import type { Contribution, Policy, Signal, Summary } from '../../contracts/internal/mcp-guard/pipeline.js';

const uniqSorted = (xs: Iterable<string>): string[] => [...new Set(xs)].sort();

/**
 * Correlated signals (same group) count once at their strongest weight; each category is
 * capped, the capped totals are summed, and the score is compared with the review threshold.
 */
export function summarize(signals: readonly Signal[], policy: Policy): Summary {
  const groups = new Map<string, Signal[]>();
  for (const s of signals) groups.set(s.group, [...(groups.get(s.group) ?? []), s]);
  const ids = [...groups.keys()].sort();

  const contributions: Contribution[] = [];
  const criticalGroups: string[] = [];
  const reviewGroups: string[] = [];
  const counts: Record<string, number> = {};
  for (const id of ids) {
    const members = groups.get(id) ?? [];
    if (members.some(m => m.critical)) criticalGroups.push(id);
    if (members.some(m => m.review)) reviewGroups.push(id);
    for (const kind of uniqSorted(members.map(m => m.kind))) counts[kind] = (counts[kind] ?? 0) + 1;
    const strongest = [...members].sort(
      (a, b) => (policy.weights[b.kind] ?? 0) - (policy.weights[a.kind] ?? 0) || (a.category < b.category ? -1 : 1),
    )[0];
    const weight = policy.weights[strongest.kind] ?? 0;
    if (weight > 0) {
      contributions.push({
        group: id,
        category: strongest.category,
        weight,
        evidenceIds: uniqSorted(members.flatMap(m => m.evidenceIds)),
      });
    }
  }

  const raw: Record<string, number> = {};
  for (const c of contributions) raw[c.category] = (raw[c.category] ?? 0) + c.weight;
  const categoryTotals: Record<string, number> = {};
  for (const [category, total] of Object.entries(raw)) {
    categoryTotals[category] = Math.min(total, policy.categoryCaps[category] ?? total);
  }
  const score = Object.values(categoryTotals).reduce((a, b) => a + b, 0);
  return {
    criticalGroups,
    reviewGroups,
    contributions,
    categoryTotals,
    score,
    riskReview: score >= policy.reviewThreshold,
    counts,
  };
}
