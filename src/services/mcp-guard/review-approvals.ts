// Routes MCP review decisions through the operator consent flow (ADR 0017). A decision
// request opens a system approval; only an approved approval applies the review decision,
// and `ReviewService.decide` re-checks the digests so a moved subject is still refused.

import type { Changes } from './changes.js';
import type { ReadFirst } from './read-first.js';
import type { ReviewOutcome, ReviewService } from './review.js';
import { logger } from '../../common/logger.js';

export const MCP_REVIEW_TOOL = 'mcp_review';
const IDENTITY = 'system:mcp-review';
const CWD = '/mcp-review';
/** Bounds one sweep so a first-seen fleet cannot flood the queue and the push channel. */
const MAX_PROPOSALS_PER_SWEEP = 25;
const MAX_CONTEXT = 560;

/** How much is different from the version that was approved last. */
function changesOf(changes: Partial<Changes> | undefined): string {
  if (typeof changes?.added !== 'number' || typeof changes.changed !== 'number' || typeof changes.removed !== 'number') return '';
  if (changes.added + changes.changed + changes.removed === 0) return 'No tool has changed since the last approval';
  return `Since the last approval: ${changes.added} new, ${changes.changed} changed, ${changes.removed} removed`;
}

/**
 * The reasons of a review, what has changed, what is known about its tools, and a passage: the one that most looks like an order to
 * the model, if it is marked, or else the first that is new. All of it comes from upstream metadata, so it is bounded. The request is
 * shown in the admin UI and isn't part of a notification.
 */
function detailsOf(findingsJson: string | null, tools: string): string {
  try {
    const { reasons, readFirst, changes } = JSON.parse(findingsJson ?? '{}') as { reasons?: unknown; readFirst?: readonly Partial<ReadFirst>[]; changes?: Partial<Changes> };
    const codes = Array.isArray(reasons) ? reasons.filter((r): r is string => typeof r === 'string').join('; ') : '';
    const first = Array.isArray(readFirst) ? readFirst[0] : undefined;
    const compared = changesOf(changes);
    const what = first?.marked === true ? 'Reads like an order, in' : compared !== '' && first ? 'New text, in' : '';
    // The text around an order can be longer than a request, so the order itself is quoted.
    const passage = what === '' ? '' : `${what} ${first?.tool}: "${first?.order ?? first?.passage}"`.replace(/[\p{Cc}\p{Cf}]/gu, ' ');
    return [codes, compared, tools, passage].filter(part => part !== '').join('. ');
  } catch {
    return tools;
  }
}

/** The slice of ApprovalService this coordinator depends on. */
export interface McpReviewApprovalsPort {
  get(id: string): Promise<{ argv: readonly string[]; status: string; expires_at: number } | null>;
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
   * Open one approval per pending review that has no live one (idempotent: an
   * identical live request is reused). Returns how many requests succeeded.
   */
  openPending(): Promise<number>;
}

export interface ReviewApprovalsDeps {
  readonly review: ReviewService;
  readonly approvals: McpReviewApprovalsPort;
  /** One sentence about what the tools of this version do. An approval counts for that as well (ADR 0024). */
  readonly aboutTools?: (subjectKey: string, subjectDigest: string) => Promise<string>;
  readonly now?: () => number;
}

export function createReviewApprovals(deps: ReviewApprovalsDeps): ReviewApprovals {
  const now = deps.now ?? Date.now;
  /** Without it, the request is there all the same. */
  const aboutTools = async (subjectKey: string, subjectDigest: string): Promise<string> => {
    try { return await deps.aboutTools?.(subjectKey, subjectDigest) ?? ''; } catch { return ''; }
  };
  // Rotates the sweep window so reviews beyond the per-sweep cap are proposed on later sweeps.
  let cursor = 0;
  return {
    async requestDecision(input) {
      const pre = await deps.review.check(input);
      if (pre !== 'ok') return { outcome: pre };
      const tools = input.status === 'approved' ? await aboutTools(input.subjectKey, input.subjectDigest) : '';
      const created = await deps.approvals.requestSystemApproval({
        tool: MCP_REVIEW_TOOL,
        argv: [input.subjectKey, input.subjectDigest, input.findingsDigest, input.status],
        rule: MCP_REVIEW_TOOL,
        matched: null,
        profile: IDENTITY,
        tokenId: IDENTITY,
        cwd: CWD,
        approvalContext: `mcp review ${input.status}: ${input.subjectKey.slice(0, 160)} (requested by ${input.by.slice(0, 80)})${tools && ` — ${tools}`}`,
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
        const details = detailsOf(r.findingsJson, await aboutTools(r.subjectKey, r.subjectDigest));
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
            approvalContext: (details === '' ? head : `${head} — ${details}`).slice(0, MAX_CONTEXT),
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
      if (row.expires_at <= now()) return false;
      // Three-part argv is an auto-opened proposal: the approver's answer is the decision either way.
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
