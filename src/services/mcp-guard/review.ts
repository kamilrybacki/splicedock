// Operator review of held MCP subjects (ADR 0017). A decision is bound to the exact
// (subject digest, findings digest) the operator saw, applies once, and is refused when
// the subject has since changed. Permission (`system:mcp-review`) is enforced by the caller.

import type { McpGuardRepository, ReviewRow } from '../../contracts/outbound/mcp-guard.js';

export type ReviewOutcome = 'decided' | 'already-decided' | 'stale' | 'not-found';

export interface ReviewDecisionInput {
  readonly subjectKey: string;
  readonly subjectDigest: string;
  readonly findingsDigest: string;
  readonly status: 'approved' | 'rejected';
  readonly by: string;
}

export interface ReviewService {
  listPending(): Promise<readonly ReviewRow[]>;
  decide(input: ReviewDecisionInput): Promise<ReviewOutcome>;
  /** Read-only precondition of `decide`: 'ok' means a decision would currently be accepted. */
  check(input: Omit<ReviewDecisionInput, 'by' | 'status'>): Promise<'ok' | Exclude<ReviewOutcome, 'decided'>>;
}

export interface ReviewServiceOptions {
  readonly repo: McpGuardRepository;
  readonly now?: () => number;
  /** Fires after a decision landed, so the caller can re-assess at once (a rejection must reach a live upstream). Never throws into the decision. */
  readonly onDecided?: (decision: ReviewDecisionInput) => void | Promise<unknown>;
}

export function createReviewService(opts: ReviewServiceOptions): ReviewService {
  const now = opts.now ?? Date.now;
  return {
    listPending: () => opts.repo.listReviews('pending'),
    async check(input) {
      const review = await opts.repo.getReview(input.subjectKey, input.subjectDigest, input.findingsDigest);
      if (!review) return 'not-found';
      if (review.status !== 'pending') return 'already-decided';
      const gen = await opts.repo.getGeneration(input.subjectKey);
      return gen && gen.subjectDigest === input.subjectDigest ? 'ok' : 'stale';
    },
    async decide(input) {
      const by = input.by.trim();
      if (by === '') throw new Error('approver identity required');
      const review = await opts.repo.getReview(input.subjectKey, input.subjectDigest, input.findingsDigest);
      if (!review) return 'not-found';
      if (review.status !== 'pending') return 'already-decided';
      const gen = await opts.repo.getGeneration(input.subjectKey);
      if (!gen || gen.subjectDigest !== input.subjectDigest) return 'stale';
      const ok = await opts.repo.decideReview(input.subjectKey, input.subjectDigest, input.findingsDigest, input.status, by, now());
      if (ok) {
        try { void Promise.resolve(opts.onDecided?.({ ...input, by })).catch(() => undefined); } catch { /* a failing hook never undoes a decision */ }
        return 'decided';
      }
      // The conditional update lost: either another decision won or the subject moved on meanwhile.
      const after = await opts.repo.getReview(input.subjectKey, input.subjectDigest, input.findingsDigest);
      return after && after.status !== 'pending' ? 'already-decided' : 'stale';
    },
  };
}
