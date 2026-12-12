// skill_usage persistence. Deltas are added into per-hour buckets with a
// single upsert each, so two replicas flushing the same bucket just sum.

import type { SkillUsageRow } from '../../../contracts/outbound/repositories.js';
import type { SqlDb } from '../base.js';

export async function addSkillUsage(db: SqlDb, rows: readonly SkillUsageRow[]): Promise<void> {
  if (rows.length === 0) return;
  await db.transaction(async () => {
    const stmt = db.prepare(
      `INSERT INTO skill_usage (skill, profile, hour, reads, last_ts) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(skill, profile, hour) DO UPDATE SET
         reads   = skill_usage.reads + excluded.reads,
         last_ts = CASE WHEN excluded.last_ts > skill_usage.last_ts
                        THEN excluded.last_ts ELSE skill_usage.last_ts END`,
    );
    for (const r of rows) await stmt.run(r.skill, r.profile, r.hour, r.reads, r.last_ts);
  })();
}

export async function listSkillUsage(db: SqlDb, sinceHour: number): Promise<SkillUsageRow[]> {
  const rows = (await db
    .prepare('SELECT skill, profile, hour, reads, last_ts FROM skill_usage WHERE hour >= ? ORDER BY hour')
    .all(sinceHour)) as SkillUsageRow[];
  return rows.map((r) => ({
    skill: r.skill,
    profile: r.profile,
    hour: Number(r.hour),
    reads: Number(r.reads),
    last_ts: Number(r.last_ts),
  }));
}

export async function pruneSkillUsage(db: SqlDb, beforeHour: number): Promise<void> {
  await db.prepare('DELETE FROM skill_usage WHERE hour < ?').run(beforeHour);
}
