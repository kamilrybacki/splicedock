// Routes MCP review decisions through the operator consent flow (ADR 0017). A decision
// request opens a system approval; only an approved approval applies the review decision,
// and `ReviewService.decide` re-checks the digests so a moved subject is still refused.

import type { ReviewOutcome, ReviewService } from './review.js';
import { logger } from '../../common/logger.js';

export const MCP_REVIEW_TOOL = 'mcp_review';
const IDENTITY = 'system:mcp-review';
const CWD = '/mcp-review';

/** The slice of ApprovalService this coordinator depends on. */
export interface McpReviewApprovalsPort {
  get(id: string): Promise<{ argv: readonly string[]; status: string } | null>;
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
}

export function createReviewApprovals(deps: { review: ReviewService; approvals: McpReviewApprovalsPort }): ReviewApprovals {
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

    async onDecision(event) {
      if (event.tool !== MCP_REVIEW_TOOL || event.decision !== 'approved') return false;
      const row = await deps.approvals.get(event.id);
      if (!row) return false;
      if (row.status !== 'approved' || row.argv.length !== 4) return false;
      const [subjectKey, subjectDigest, findingsDigest, status] = row.argv;
      if (status !== 'approved' && status !== 'rejected') return false;
      const outcome = await deps.review.decide({ subjectKey, subjectDigest, findingsDigest, status, by: event.by ?? IDENTITY });
      if (outcome !== 'decided') logger.warn('mcp review decision not applied', { approval_id: event.id, outcome });
      return outcome === 'decided';
    },
  };
}
