import type { Constraint, Decision, ReviewInput, Summary } from '../../contracts/internal/mcp-guard/pipeline.js';

/** Reduces merged constraints and the bound review state to a single decision. */
export function reduceDecision(constraints: readonly Constraint[], review: ReviewInput, summary: Summary): Decision {
  const reasons = constraints.map(c => `${c.action}:${c.reason}`);
  const has = (a: Constraint['action']): boolean => constraints.some(c => c.action === a);
  const reviewNeeded = has('review') || summary.reviewGroups.length > 0 || review.candidateNew;
  const approved = review.state === 'approved' && review.matches;
  const verdictBase = has('review') ? 'suspicious' : 'clean';

  if (has('deny')) {
    return { action: 'deny', verdict: 'dangerous', quarantine: true, reasons, trace: ['deny-constraint'] };
  }
  if (review.state === 'rejected' && review.matches) {
    return { action: 'deny', verdict: 'suspicious', quarantine: false, reasons: [...reasons, 'review-rejected'], trace: ['review-rejected'] };
  }
  if (has('hold')) {
    return { action: 'hold', verdict: verdictBase, quarantine: false, reasons, trace: ['hold-constraint'] };
  }
  if (reviewNeeded && !approved) {
    return { action: 'hold', verdict: verdictBase, quarantine: false, reasons: [...reasons, 'awaiting-review'], trace: ['awaiting-review'] };
  }
  return { action: 'admit', verdict: verdictBase, quarantine: false, reasons, trace: [approved && reviewNeeded ? 'admit-approved' : 'admit'] };
}
