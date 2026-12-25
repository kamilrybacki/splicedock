// Bridge between the skill scanner and the human approval flow.
//
// The scanner treats suspicious skill content as pending until an operator
// decides. That decision must outlive a pending_approvals row (which expires),
// so the durable state lives in skill_reviews; this coordinator only creates
// and reconciles the short-lived approval requests that collect the decision.
//
// Both sides are late-bound: the registry is built before the approval service
// exists, and a decision refreshes the registry it belongs to.

import type {
  SkillReviewDecision,
  SkillReviewRepository,
  SkillReviewRow,
} from '../../contracts/outbound/repositories.js';
import type { InvalidationPublisher } from '../../contracts/outbound/invalidation/bus.js';
import { logger } from '../../common/logger.js';
import type { SkillRegistry } from './registry.js';
import type { Finding } from './scan/index.js';

/** Tool name used on pending_approvals rows created for a skill review. */
export const SKILL_REVIEW_TOOL = 'skill_review';
/** Rule label stored on the row; it is not a policy rule. */
export const SKILL_REVIEW_RULE = 'skill_review';
/** Identity recorded on the system-created row (there is no caller). */
export const SKILL_REVIEW_IDENTITY = 'system:skill-review';
/** Synthetic cwd bound into the row hash; the row never spawns anything. */
export const SKILL_REVIEW_CWD = '/skill-review';

/** What the coordinator reads from an approval row. */
interface ReviewRequest {
  readonly id: string;
  readonly status: string;
  readonly expires_at: number;
  readonly argv: readonly string[];
  readonly matched: string | null;
}

/** The slice of ApprovalService the coordinator depends on. */
export interface SkillReviewApprovals {
  get(id: string): Promise<ReviewRequest | null>;
  withdrawSystemApproval(id: string): Promise<boolean>;
  requestSystemApproval(input: {
    tool: string;
    argv: readonly string[];
    rule: string;
    matched: string | null;
    profile: string;
    tokenId: string;
    cwd: string;
    approvalContext?: string;
  }): Promise<{ id: string; expires_at: number }>;
}

export interface SkillReviewDecisionEvent {
  id: string;
  tool: string;
  decision: SkillReviewDecision;
  by: string | null;
}

export interface SkillReviewCoordinatorOptions {
  reviews: SkillReviewRepository;
  /** Injected clock for deterministic expiry handling in tests. */
  now?: () => number;
  /** Called after a decision is stored; failures are ignored. */
  onDecided?: (info: { path: string; digest: string; decision: 'approved' | 'rejected'; by: string | null }) => void;
}

/** Keep an untrusted path short; the findings themselves never enter the row. */
function trim(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}

/** Whether a request is about exactly this content. Older rows carry only the start of the digest. */
function isAbout(request: ReviewRequest, digest: string): boolean {
  const named = request.argv[1];
  return named === undefined ? request.matched !== null && digest.startsWith(request.matched) : named === digest;
}

export class SkillReviewCoordinator {
  private readonly reviews: SkillReviewRepository;
  private readonly now: () => number;
  private readonly onDecided: SkillReviewCoordinatorOptions['onDecided'];
  private approvals: SkillReviewApprovals | undefined;
  private registry: SkillRegistry | undefined;
  private publisher: InvalidationPublisher | undefined;
  /** Digest of the content that this replica held last, per skill path. */
  private readonly held = new Map<string, string>();

  constructor(options: SkillReviewCoordinatorOptions) {
    this.reviews = options.reviews;
    this.now = options.now ?? Date.now;
    this.onDecided = options.onDecided;
  }

  /** Report a stored decision to the observer; observability must never break review. */
  private notifyDecided(info: { path: string; digest: string; decision: 'approved' | 'rejected'; by: string | null }): void {
    try {
      this.onDecided?.(info);
    } catch {
      // Observability only.
    }
  }

  /** Bind the approval service once it has been constructed. */
  bindApprovals(approvals: SkillReviewApprovals): void {
    this.approvals = approvals;
  }

  /** Bind the catalog so an approved/rejected decision is applied immediately. */
  bindRegistry(registry: SkillRegistry): void {
    this.registry = registry;
  }

  /**
   * Bind the cross-replica publisher (it is built after the persistence layer).
   * A decision is announced as `skills` so sibling replicas rescan too.
   */
  bindPublisher(publisher: InvalidationPublisher): void {
    this.publisher = publisher;
  }

  /**
   * SkillRegistry.onReviewNeeded hook, called on every refresh while a skill
   * waits. Returns false while approvals are not wired yet.
   */
  readonly onReviewNeeded = async (path: string, digest: string, findings: readonly Finding[]): Promise<boolean | 'open'> =>
    await this.requestReview(path, digest, findings);

  /**
   * Create one pending approval for (path, digest) unless a live one already
   * exists (`'open'`). The durable skill_reviews row holds the decision; its
   * approval_id is the dedupe key, so an expired request is replaced, not
   * duplicated. A request belongs to one digest: when the files change, the
   * open request for the replaced content ends and a new one is created.
   */
  async requestReview(path: string, digest: string, findings: readonly Finding[]): Promise<boolean | 'open'> {
    const approvals = this.approvals;
    if (approvals === undefined) return false;
    const now = this.now();
    const previous = this.held.get(path);
    this.held.set(path, digest);

    let row;
    try {
      row = await this.reviews.getSkillReview(path, digest);
      if (row === null) {
        row = await this.reviews.upsertPendingSkillReview(path, digest, 'suspicious', JSON.stringify(findings), now);
      }
    } catch (err) {
      logger.warn('skill review lookup failed', { skill_path: path, error: (err as Error).message });
      return false;
    }

    if (row.approval_id !== null) {
      let existing: ReviewRequest | null = null;
      try {
        existing = await approvals.get(row.approval_id);
      } catch {
        // Treat an unreadable approval as absent and request a fresh one.
      }
      if (existing !== null && isAbout(existing, digest)) {
        if (existing.status === 'pending' && existing.expires_at > now) {
          // Another replica had these files first and asked. The request for the replaced ones can end now.
          if (previous !== undefined && previous !== digest) await this.withdrawReplaced(approvals, row, previous);
          return 'open';
        }
        if (existing.status === 'approved' || existing.status === 'rejected') {
          // A decision that never reached the decision hook still stands.
          const decision = existing.status;
          try {
            const changed = await this.reviews.decideSkillReview(path, digest, decision, null, now);
            if (changed) this.notifyDecided({ path, digest, decision, by: null });
          } catch { /* keep pending */ }
          return 'open';
        }
      }
    }

    try {
      const created = await approvals.requestSystemApproval({
        tool: SKILL_REVIEW_TOOL,
        // The digest is part of the request, so an open one is reused for this content only.
        argv: [`skill:${trim(path, 120)}`, digest],
        rule: SKILL_REVIEW_RULE,
        matched: trim(digest, 23),
        profile: SKILL_REVIEW_IDENTITY,
        tokenId: SKILL_REVIEW_IDENTITY,
        cwd: SKILL_REVIEW_CWD,
        approvalContext: `skill review: ${trim(path, 160)}`,
      });
      await this.reviews.setSkillReviewApprovalId(path, digest, created.id);
      await this.withdrawReplaced(approvals, row, previous);
      return true;
    } catch (err) {
      logger.warn('skill review approval request failed', { skill_path: path, error: (err as Error).message });
      return false;
    }
  }

  /**
   * End the open requests for content that `current` replaced: older content, and what this replica
   * held before. Deciding them would change nothing. Any other request belongs to newer content that
   * another replica holds. It stays open, because two replicas that end each other's requests would
   * leave the operator none to answer.
   */
  private async withdrawReplaced(approvals: SkillReviewApprovals, current: SkillReviewRow, previous: string | undefined): Promise<void> {
    try {
      for (const row of await this.reviews.listSkillReviews({ status: 'pending' })) {
        if (row.skill_path !== current.skill_path || row.aggregate_digest === current.aggregate_digest || row.approval_id === null) continue;
        if (row.created_at >= current.created_at && row.aggregate_digest !== previous) continue;
        await approvals.withdrawSystemApproval(row.approval_id);
      }
    } catch (err) {
      logger.warn('skill review: replaced request not closed', { skill_path: current.skill_path, error: (err as Error).message });
    }
  }

  /**
   * ApprovalService.onDecision hook: move the matching pending review to the
   * operator's decision and rescan so the catalog reflects it immediately.
   */
  async onDecision(event: SkillReviewDecisionEvent): Promise<boolean> {
    if (event.tool !== SKILL_REVIEW_TOOL) return false;
    if (event.decision !== 'approved' && event.decision !== 'rejected') return false;

    let row;
    try {
      const request = await this.approvals?.get(event.id);
      if (!request) return false;
      const pending = await this.reviews.listSkillReviews({ status: 'pending' });
      // The answer counts for the content the request was about.
      row = pending.find((candidate) => candidate.approval_id === event.id && isAbout(request, candidate.aggregate_digest));
    } catch (err) {
      logger.warn('skill review decision lookup failed', { approval_id: event.id, error: (err as Error).message });
      return false;
    }
    if (row === undefined) return false;

    let changed: boolean;
    try {
      changed = await this.reviews.decideSkillReview(
        row.skill_path,
        row.aggregate_digest,
        event.decision,
        event.by,
        this.now(),
      );
    } catch (err) {
      logger.warn('skill review decision write failed', { skill_path: row.skill_path, error: (err as Error).message });
      return false;
    }
    if (!changed) return false;
    this.notifyDecided({ path: row.skill_path, digest: row.aggregate_digest, decision: event.decision, by: event.by });

    if (this.registry !== undefined) {
      try {
        await this.registry.refresh();
      } catch (err) {
        logger.warn('skill catalog refresh after review decision failed', { error: (err as Error).message });
      }
    }
    // Outside the refresh guard: a failed local rescan must not keep siblings stale.
    // `publish` never rejects.
    await this.publisher?.publish('skills');
    return true;
  }
}
