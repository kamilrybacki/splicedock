// Adapts the SQL-backed SkillReviewRepository (contracts/outbound) to the
// scanner's narrow SkillReviewStore port. Composition-root code owns the
// database adapter; the skills core only sees this port.

import type {
  SkillReviewRepository,
  SkillReviewRow,
} from '../../../../contracts/outbound/repositories.js';
import type {
  SkillReviewRecord,
  SkillReviewStatus,
  SkillReviewStore,
} from '../../review.js';

function toRecord(row: SkillReviewRow): SkillReviewRecord {
  return {
    status: row.status,
    verdict: row.verdict,
    findingsJson: row.findings_json,
    approvalId: row.approval_id,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    createdAt: row.created_at,
  };
}

/** Port implementation used by SkillRegistry; writes go to the durable table. */
export function repositorySkillReviewStore(repo: SkillReviewRepository): SkillReviewStore {
  return {
    async get(path, digest) {
      const row = await repo.getSkillReview(path, digest);
      return row === null ? null : toRecord(row);
    },
    async upsertPending(path, digest, verdict, findingsJson, now) {
      return toRecord(await repo.upsertPendingSkillReview(path, digest, verdict, findingsJson, now));
    },
    setApprovalId(path, digest, approvalId) {
      return repo.setSkillReviewApprovalId(path, digest, approvalId);
    },
    updateScan(path, digest, verdict, findingsJson) {
      return repo.updateSkillReviewScan(path, digest, verdict, findingsJson);
    },
    async list(opts: { status?: SkillReviewStatus } = {}) {
      return (await repo.listSkillReviews(opts)).map(toRecord);
    },
  };
}
