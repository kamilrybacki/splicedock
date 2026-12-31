// Persistence port for MCP Guard (ADR 0017). Dialect-neutral; implemented in database/adapters.

export type ReviewStatus = 'pending' | 'approved' | 'rejected' | 'superseded';

export interface GenerationRow {
  readonly subjectKey: string;
  readonly subjectDigest: string;
  readonly generation: number;
  readonly admittedGeneration: number | null;
  readonly admittedAssessmentId: string | null;
  /** Opaque token of the evidence revision the admission relied on; null when none was recorded. */
  readonly admittedEvidence: string | null;
  /** Sequence handed to the assessment that started with this row update (monotonic per subject). */
  readonly assessmentSeq: number;
  /** Sequence of the newest-started assessment whose verdict has been applied; older ones are refused. */
  readonly appliedSeq: number;
  readonly updatedAt: number;
}

export interface AssessmentInsert {
  readonly id: string;
  readonly subjectKey: string;
  readonly subjectDigest: string;
  readonly generation: number;
  readonly verdict: string;
  readonly action: string;
  readonly findingsJson: string;
  readonly createdAt: number;
}

export type AssessmentRow = AssessmentInsert;

export interface ReviewRow {
  readonly subjectKey: string;
  readonly subjectDigest: string;
  readonly findingsDigest: string;
  /** Canonical findings the operator reviews; null for rows opened before findings were stored. */
  readonly findingsJson: string | null;
  readonly status: ReviewStatus;
  readonly decidedBy: string | null;
  readonly decidedAt: number | null;
  readonly createdAt: number;
}

export interface ApprovedVersion {
  readonly decidedAt: number;
  /** Null for a version from before manifests were kept, and for one that was too long. */
  readonly manifestJson: string | null;
}

export interface SensitivityKey {
  readonly profile: string;
  readonly agent: string;
  readonly tokenId: string;
}

export interface McpGuardRepository {
  /**
   * Starts an assessment: records the subject digest, advances the generation when the digest changed
   * (revoking any admission) and hands out the next per-subject sequence (`assessmentSeq`) in the same
   * statement. The assessment that STARTED last has the highest sequence and wins, whatever order the
   * results come back in: admit, refresh and revoke below only apply while their sequence is not older
   * than the newest one already applied, and record it atomically with the change.
   */
  advanceGeneration(subjectKey: string, subjectDigest: string, now: number): Promise<GenerationRow>;
  /**
   * Applies a deny/hold: clears the admission (bumping the generation when one was admitted) while the
   * digest is unchanged and no newer-started assessment has applied. Records `seq` as applied even when
   * nothing was admitted, so an older allow that finishes later cannot admit past this hold. Returns
   * whether the verdict was applied.
   */
  revokeIfCurrent(subjectKey: string, subjectDigest: string, seq: number, now: number): Promise<boolean>;
  getGeneration(subjectKey: string): Promise<GenerationRow | null>;
  /** Applies an allow (admits) unless the digest moved or a newer-started assessment already applied. */
  admitIfCurrent(subjectKey: string, subjectDigest: string, seq: number, assessmentId: string, now: number, evidence?: string | null): Promise<boolean>;
  /** Re-binds an existing admission to the evidence an allow assessed; same sequence rule as `admitIfCurrent`. */
  refreshEvidence(subjectKey: string, subjectDigest: string, seq: number, evidence: string | null): Promise<boolean>;
  isAdmitted(subjectKey: string, subjectDigest: string): Promise<boolean>;
  insertAssessment(row: AssessmentInsert): Promise<void>;
  /** Newest assessments first; read-only, for the admin event log. */
  listRecentAssessments(limit: number): Promise<readonly AssessmentRow[]>;
  openReview(subjectKey: string, subjectDigest: string, findingsDigest: string, now: number, findingsJson?: string): Promise<ReviewRow>;
  /**
   * `openReview` for an assessment that holds: applies only while `seq` is still the latest-started
   * sequence of this digest, so a stale hold cannot supersede the winning hold's pending review.
   * Returns null when it did not apply. `manifestJson` is kept with the review, so that the next version can be compared with it once
   * it is approved.
   */
  openReviewIfLatest(subjectKey: string, subjectDigest: string, findingsDigest: string, now: number, findingsJson: string | undefined, seq: number, manifestJson?: string): Promise<ReviewRow | null>;
  /** pending -> approved|rejected exactly once. */
  decideReview(subjectKey: string, subjectDigest: string, findingsDigest: string, status: 'approved' | 'rejected', by: string, now: number): Promise<boolean>;
  listReviews(status: ReviewStatus): Promise<readonly ReviewRow[]>;
  getReview(subjectKey: string, subjectDigest: string, findingsDigest: string): Promise<ReviewRow | null>;
  /** The version of a subject that was approved last. Null when none was. */
  lastApproved(subjectKey: string): Promise<ApprovedVersion | null>;
  /** Keeps the manifest of the version that was approved last, if that is this one and it was approved before manifests were kept. */
  keepApproved(subjectKey: string, subjectDigest: string, manifestJson: string): Promise<void>;
  markSensitive(key: SensitivityKey, expiresAt: number): Promise<void>;
  isSensitive(key: SensitivityKey, now: number): Promise<boolean>;
}
