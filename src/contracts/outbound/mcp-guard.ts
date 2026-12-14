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

export interface SensitivityKey {
  readonly profile: string;
  readonly agent: string;
  readonly tokenId: string;
}

export interface McpGuardRepository {
  /** Records the subject digest and advances the generation (revokes any admission). */
  advanceGeneration(subjectKey: string, subjectDigest: string, now: number): Promise<GenerationRow>;
  /**
   * Compare-and-revoke for a deny/hold on an admitted subject: bumps the generation and clears the
   * admission only while the row is still the admission the assessment started from (same digest,
   * generation and bound evidence). A newer assessment that already re-bound the admission makes
   * this a no-op, so a stale result can never clear it. Returns whether it revoked.
   */
  revokeIfCurrent(subjectKey: string, subjectDigest: string, generation: number, admittedEvidence: string | null, now: number): Promise<boolean>;
  getGeneration(subjectKey: string): Promise<GenerationRow | null>;
  /** Compare-and-set: admits only if (digest, generation) are still current. */
  admitIfCurrent(subjectKey: string, subjectDigest: string, generation: number, assessmentId: string, now: number, evidence?: string | null): Promise<boolean>;
  /** Compare-and-set re-binding of an existing admission to a newer evidence revision. */
  refreshEvidence(subjectKey: string, subjectDigest: string, generation: number, evidence: string | null): Promise<boolean>;
  isAdmitted(subjectKey: string, subjectDigest: string): Promise<boolean>;
  insertAssessment(row: AssessmentInsert): Promise<void>;
  openReview(subjectKey: string, subjectDigest: string, findingsDigest: string, now: number, findingsJson?: string): Promise<ReviewRow>;
  /** pending -> approved|rejected exactly once. */
  decideReview(subjectKey: string, subjectDigest: string, findingsDigest: string, status: 'approved' | 'rejected', by: string, now: number): Promise<boolean>;
  listReviews(status: ReviewStatus): Promise<readonly ReviewRow[]>;
  getReview(subjectKey: string, subjectDigest: string, findingsDigest: string): Promise<ReviewRow | null>;
  markSensitive(key: SensitivityKey, expiresAt: number): Promise<void>;
  isSensitive(key: SensitivityKey, now: number): Promise<boolean>;
}
