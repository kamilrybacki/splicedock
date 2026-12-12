import type { SqlDb } from '../../../base.js';

/**
 * Per-hour SKILL.md read counts. Rows are additive buckets keyed by
 * (skill, profile, hour): every replica adds its own deltas, so the table
 * holds the cluster-wide total without any per-replica bookkeeping.
 */
export async function migrateSkillUsage(db: SqlDb): Promise<void> {
  await db.exec(`CREATE TABLE IF NOT EXISTS skill_usage (
    skill   TEXT NOT NULL,
    profile TEXT NOT NULL,
    hour    INTEGER NOT NULL,
    reads   INTEGER NOT NULL DEFAULT 0,
    last_ts INTEGER NOT NULL,
    PRIMARY KEY (skill, profile, hour)
  );
  CREATE INDEX IF NOT EXISTS skill_usage_hour ON skill_usage (hour);`);
}
