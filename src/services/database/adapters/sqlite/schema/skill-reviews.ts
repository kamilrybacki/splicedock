import type { SqlDb } from '../../../base.js';

/**
 * Durable skill review decisions, keyed by the exact skill content that was
 * reviewed. Kept apart from pending_approvals because approval rows expire;
 * a decision here must outlive the approval that may have produced it.
 */
export async function migrateSkillReviews(db: SqlDb): Promise<void> {
  await db.exec(`CREATE TABLE IF NOT EXISTS skill_reviews (
    skill_path       TEXT NOT NULL,
    aggregate_digest TEXT NOT NULL,
    verdict          TEXT NOT NULL,
    findings_json    TEXT NOT NULL,
    status           TEXT NOT NULL DEFAULT 'pending',
    approval_id      TEXT,
    decided_by       TEXT,
    decided_at       INTEGER,
    created_at       INTEGER NOT NULL,
    PRIMARY KEY (skill_path, aggregate_digest)
  );
  CREATE INDEX IF NOT EXISTS skill_reviews_status ON skill_reviews (status, created_at);`);
}
