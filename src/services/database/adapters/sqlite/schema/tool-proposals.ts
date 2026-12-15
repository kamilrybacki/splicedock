import type { SqlDb } from '../../../base.js';

/** Agent-proposed runtime tool drafts awaiting human approval. Idempotent; additive only. */
export async function migrateToolProposals(db: SqlDb): Promise<void> {
  await db.exec(`CREATE TABLE IF NOT EXISTS tool_proposals (
    id TEXT PRIMARY KEY,
    tool_id TEXT NOT NULL,
    driver TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    proposal_json TEXT NOT NULL,
    auth_requirement_json TEXT,
    rationale TEXT,
    findings_json TEXT NOT NULL DEFAULT '[]',
    matching_profiles_json TEXT NOT NULL DEFAULT '[]',
    proposed_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    decided_at INTEGER,
    decided_by TEXT,
    decision_note TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_tool_proposals_status_created
    ON tool_proposals (status, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_tool_proposals_tool_status
    ON tool_proposals (tool_id, status);`);
}
