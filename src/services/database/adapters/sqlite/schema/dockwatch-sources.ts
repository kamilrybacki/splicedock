import type { SqlDb } from '../../../base.js';

/** Custom Dockwatch source tables (ADR 0018). Idempotent; additive only. */
export async function migrateDockwatchSources(db: SqlDb): Promise<void> {
  await db.exec(`CREATE TABLE IF NOT EXISTS dockwatch_source_versions (
    id TEXT NOT NULL, version INTEGER NOT NULL, definition_json TEXT NOT NULL,
    created_at INTEGER NOT NULL, created_by TEXT NOT NULL, PRIMARY KEY (id, version)
  );
  CREATE TABLE IF NOT EXISTS dockwatch_source_state (
    id TEXT PRIMARY KEY, active_version INTEGER, mode TEXT NOT NULL DEFAULT 'audit', updated_at INTEGER NOT NULL
  );`);
}
