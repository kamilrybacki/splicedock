// Port for durable skill review decisions (the content scanner's outcome for
// one exact (skill path, aggregate digest) pair).
//
// The registry only needs four operations: look a decision up, create a pending
// row for unseen content, bind an approval id, and list rows for admin. The
// database adapter (src/contracts/outbound/repositories.ts SkillReviewRepository)
// implements the same shape with its own row naming; composition maps the two.

export type SkillReviewStatus = 'pending' | 'approved' | 'rejected';
export type SkillReviewDecision = 'approved' | 'rejected';

/**
 * One cached decision. Only `status` is load-bearing for serving: a cached row
 * lets the registry skip a re-scan. `verdict` and `findingsJson` are carried so
 * a cached suspicious row can still be reported and handed to the review hook.
 */
export interface SkillReviewRecord {
  status: SkillReviewStatus;
  verdict?: string;
  findingsJson?: string;
  approvalId?: string | null;
  decidedBy?: string | null;
  decidedAt?: number | null;
  createdAt?: number;
}

/** Store the registry consults before scanning and after finding a new verdict. */
export interface SkillReviewStore {
  get(path: string, digest: string): Promise<SkillReviewRecord | null>;
  /** Insert a pending row, or return the existing row for this content unchanged. */
  upsertPending(
    path: string,
    digest: string,
    verdict: string,
    findingsJson: string,
    now: number,
  ): Promise<SkillReviewRecord>;
  setApprovalId(path: string, digest: string, approvalId: string | null): Promise<boolean>;
  /** Rewrite verdict and findings of a still-pending row. False when the row is decided or absent. */
  updateScan(path: string, digest: string, verdict: string, findingsJson: string): Promise<boolean>;
  list(opts?: { status?: SkillReviewStatus }): Promise<readonly SkillReviewRecord[]>;
}
