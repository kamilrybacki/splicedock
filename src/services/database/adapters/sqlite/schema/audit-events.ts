import type { SqlDb } from '../../../base.js';

/**
 * Bounded recent audit events for the WebUI Overview / Audit feed.
 * Survives pod restarts and keeps multi-replica dashboards consistent.
 * Never stores argument content — only tool, decision, rule label, arg count and request id.
 */
export async function migrateAuditEvents(db: SqlDb): Promise<void> {
  await db.exec(`CREATE TABLE IF NOT EXISTS audit_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    ts         INTEGER NOT NULL,
    tool       TEXT NOT NULL,
    decision   TEXT NOT NULL,
    rule       TEXT,
    argv_len   INTEGER NOT NULL,
    request_id TEXT
  );
  CREATE INDEX IF NOT EXISTS audit_events_ts ON audit_events (ts DESC, id DESC);
  CREATE INDEX IF NOT EXISTS audit_events_tool_ts ON audit_events (tool, ts DESC, id DESC);
  CREATE INDEX IF NOT EXISTS audit_events_decision_ts ON audit_events (decision, ts DESC, id DESC);`);
}
