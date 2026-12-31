import type { SqlDb } from '../../../base.js';

/** MCP Guard tables (ADR 0017 and 0024). Idempotent; additive only. */
export async function migrateMcpGuard(db: SqlDb): Promise<void> {
  await db.exec(`CREATE TABLE IF NOT EXISTS mcp_generations (
    subject_key             TEXT PRIMARY KEY,
    subject_digest          TEXT NOT NULL,
    generation              INTEGER NOT NULL,
    admitted_generation     INTEGER,
    admitted_assessment_id  TEXT,
    updated_at              INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS mcp_assessments (
    id TEXT PRIMARY KEY, subject_key TEXT NOT NULL, subject_digest TEXT NOT NULL, generation INTEGER NOT NULL,
    verdict TEXT NOT NULL, action TEXT NOT NULL, findings_json TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS mcp_assessments_subject ON mcp_assessments (subject_key, created_at);
  CREATE INDEX IF NOT EXISTS mcp_assessments_recent ON mcp_assessments (created_at, id);
  CREATE TABLE IF NOT EXISTS mcp_reviews (
    subject_key TEXT NOT NULL, subject_digest TEXT NOT NULL, findings_digest TEXT NOT NULL, findings_json TEXT, manifest_json TEXT,
    status TEXT NOT NULL DEFAULT 'pending', decided_by TEXT, decided_at INTEGER, created_at INTEGER NOT NULL,
    PRIMARY KEY (subject_key, subject_digest, findings_digest)
  );
  CREATE TABLE IF NOT EXISTS mcp_admissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, subject_key TEXT NOT NULL, subject_digest TEXT NOT NULL,
    generation INTEGER NOT NULL, assessment_id TEXT NOT NULL, admitted_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS mcp_subject_indicators (
    subject_key TEXT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (subject_key, kind, value)
  );
  CREATE TABLE IF NOT EXISTS mcp_sensitivity (
    profile TEXT NOT NULL, agent TEXT NOT NULL, token_id TEXT NOT NULL, expires_at INTEGER NOT NULL,
    PRIMARY KEY (profile, agent, token_id)
  );
  CREATE TABLE IF NOT EXISTS mcp_server_tools (
    subject_key TEXT PRIMARY KEY, subject_digest TEXT NOT NULL, address TEXT NOT NULL, tools_json TEXT NOT NULL, outside_text INTEGER,
    revision INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT
  );
  CREATE TABLE IF NOT EXISTS mcp_outside_text (
    profile TEXT NOT NULL, agent TEXT NOT NULL, token_id TEXT NOT NULL, source TEXT NOT NULL, expires_at INTEGER NOT NULL,
    PRIMARY KEY (profile, agent, token_id)
  );
  CREATE TABLE IF NOT EXISTS mcp_change_counts (
    day INTEGER NOT NULL, source TEXT NOT NULL, tool TEXT NOT NULL, kind TEXT NOT NULL, calls INTEGER NOT NULL,
    PRIMARY KEY (day, source, tool, kind)
  );
  CREATE TABLE IF NOT EXISTS mcp_replay_projections (
    profile TEXT NOT NULL, run_id TEXT NOT NULL, phase TEXT NOT NULL, seq INTEGER NOT NULL,
    tool TEXT NOT NULL, kind TEXT NOT NULL, method TEXT NOT NULL, target TEXT NOT NULL,
    body_digest TEXT NOT NULL, bytes INTEGER NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    PRIMARY KEY (profile, run_id, phase, seq)
  );`);
  const cols = (await db.prepare("PRAGMA table_info('mcp_reviews')").all()) as Array<{ name: string }>;
  for (const col of ['findings_json', 'manifest_json']) {
    if (!cols.some(c => c.name === col)) await db.exec(`ALTER TABLE mcp_reviews ADD COLUMN ${col} TEXT`);
  }
  const genCols = (await db.prepare("PRAGMA table_info('mcp_generations')").all()) as Array<{ name: string }>;
  if (!genCols.some(c => c.name === 'admitted_evidence')) await db.exec('ALTER TABLE mcp_generations ADD COLUMN admitted_evidence TEXT');
  for (const col of ['assess_seq', 'applied_seq']) {
    if (!genCols.some(c => c.name === col)) await db.exec(`ALTER TABLE mcp_generations ADD COLUMN ${col} INTEGER NOT NULL DEFAULT 0`);
  }
}
