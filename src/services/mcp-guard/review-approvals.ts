// Routes MCP review decisions through the operator consent flow (ADR 0017). A decision
// request opens a system approval; only an approved approval applies the review decision,
// and `ReviewService.decide` re-checks the digests so a moved subject is still refused.

import type { ReviewOutcome, ReviewService } from './review.js';
import { logger } from '../../common/logger.js';

export const MCP_REVIEW_TOOL = 'mcp_review';
const IDENTITY = 'system:mcp-review';
const CWD = '/mcp-review';
/** Bounds one sweep so a first-seen fleet cannot flood the queue and the push channel. */
const MAX_PROPOSALS_PER_SWEEP = 25;
const MAX_CONTEXT = 560;

/** The review's human-readable reasons; they come from upstream metadata, so they are bounded. */
function reasonsOf(findingsJson: string | null): string {
  if (findingsJson === null) return '';
  try {
    const reasons = (JSON.parse(findingsJson) as { reasons?: unknown }).reasons;
    return Array.isArray(reasons) ? reasons.filter((r): r is string => typeof r === 'string').join('; ') : '';
  } catch {
    return '';
  }
}

/** The slice of ApprovalService this coordinator depends on. */
export interface McpReviewApprovalsPort {
  get(id: string): Promise<{ argv: readonly string[]; status: string; expires_at?: number } | null>;
  requestSystemApproval(input: {
    tool: string; argv: readonly string[]; rule: string; matched: string | null;
    profile: string; tokenId: string; cwd: string; approvalContext?: string;
  }): Promise<{ id: string; expires_at: number }>;
}

export interface DecisionRequest {
  readonly subjectKey: string;
  readonly subjectDigest: string;
  readonly findingsDigest: string;
  readonly status: 'approved' | 'rejected';
}

export type RequestResult =
  | { readonly outcome: 'requested'; readonly approvalId: string }
  | { readonly outcome: Exclude<ReviewOutcome, 'decided'> };

export interface DecisionEvent {
  readonly id: string;
  readonly tool: string;
  readonly decision: 'approved' | 'rejected';
  readonly by: string | null;
}

export interface ReviewApprovals {
  requestDecision(input: DecisionRequest & { by: string }): Promise<RequestResult>;
  onDecision(event: DecisionEvent): Promise<boolean>;
  /**
   * Open one swipeable approval per pending review that has no live one (idempotent: an
   * identical live request is reused). Returns how many requests succeeded.
   */
  openPending(): Promise<number>;
}

export function createReviewApprovals(deps: { review: ReviewService; approvals: McpReviewApprovalsPort; now?: () => number }): ReviewApprovals {
  const now = deps.now ?? Date.now;
  // Rotates the sweep window so reviews beyond the per-sweep cap are proposed on later sweeps.
  let cursor = 0;
  return {
    async requestDecision(input) {
      const pre = await deps.review.check(input);
      if (pre !== 'ok') return { outcome: pre };
      const created = await deps.approvals.requestSystemApproval({
        tool: MCP_REVIEW_TOOL,
        argv: [input.subjectKey, input.subjectDigest, input.findingsDigest, input.status],
        rule: MCP_REVIEW_TOOL,
        matched: null,
        profile: IDENTITY,
        tokenId: IDENTITY,
        cwd: CWD,
        approvalContext: `mcp review ${input.status}: ${input.subjectKey.slice(0, 160)} (requested by ${input.by.slice(0, 80)})`,
      });
      return { outcome: 'requested', approvalId: created.id };
    },

    async openPending() {
      const pending = await deps.review.listPending();
      let opened = 0;
      const start = pending.length === 0 ? 0 : cursor % pending.length;
      const batch = [...pending.slice(start), ...pending.slice(0, start)].slice(0, MAX_PROPOSALS_PER_SWEEP);
      cursor = pending.length === 0 ? 0 : (start + batch.length) % pending.length;
      for (const r of batch) {
        const reasons = reasonsOf(r.findingsJson);
        const head = `mcp review: ${r.subjectKey.slice(0, 160)}`;
        try {
          await deps.approvals.requestSystemApproval({
            tool: MCP_REVIEW_TOOL,
            argv: [r.subjectKey, r.subjectDigest, r.findingsDigest],
            rule: MCP_REVIEW_TOOL,
            matched: null,
            profile: IDENTITY,
            tokenId: IDENTITY,
            cwd: CWD,
            approvalContext: (reasons === '' ? head : `${head} — ${reasons}`).slice(0, MAX_CONTEXT),
          });
          opened += 1;
        } catch (err) {
          logger.warn('mcp review proposal failed', { subject: r.subjectKey.slice(0, 160), error: (err as Error).message });
        }
      }
      return opened;
    },

    async onDecision(event) {
      if (event.tool !== MCP_REVIEW_TOOL) return false;
      const row = await deps.approvals.get(event.id);
      if (!row || row.status !== event.decision) return false;
      // An overdue row can still read as pending/decided until the expiry sweep runs: never act on it.
      if (row.expires_at !== undefined && row.expires_at <= now()) return false;
      // Three-part argv is an auto-opened proposal: the swipe is the decision either way.
      // Four-part argv is an explicit request whose status is baked in; only approving it applies.
      let status: 'approved' | 'rejected';
      if (row.argv.length === 3) status = event.decision;
      else if (row.argv.length === 4 && event.decision === 'approved' && (row.argv[3] === 'approved' || row.argv[3] === 'rejected')) status = row.argv[3];
      else return false;
      const [subjectKey, subjectDigest, findingsDigest] = row.argv;
      const outcome = await deps.review.decide({ subjectKey, subjectDigest, findingsDigest, status, by: event.by ?? IDENTITY });
      if (outcome !== 'decided') logger.warn('mcp review decision not applied', { approval_id: event.id, outcome });
      return outcome === 'decided';
    },
  };
}

/**
 * Keep every pending review proposed to the operator: once now, then on a timer so an expired
 * request is replaced. A failed sweep is logged and retried on the next tick; returns the stop fn.
 */
export function startProposalSweep(approvals: Pick<ReviewApprovals, 'openPending'>, intervalMs: number): () => void {
  let running = false;
  const sweep = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await approvals.openPending();
    } catch (err) {
      logger.warn('mcp review proposal sweep failed', { error: (err as Error).message });
    } finally {
      running = false;
    }
  };
  void sweep();
  const timer = setInterval(() => { void sweep(); }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
