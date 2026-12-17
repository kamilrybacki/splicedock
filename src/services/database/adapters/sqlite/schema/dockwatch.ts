import type { SqlDb } from '../../../base.js';

/** Dockwatch tables (ADR 0017). Idempotent; additive only. */
export async function migrateDockwatch(db: SqlDb): Promise<void> {
  await db.exec(`CREATE TABLE IF NOT EXISTS dockwatch_leases (
    source TEXT PRIMARY KEY, holder TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS dockwatch_feed_runs (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, url_template TEXT NOT NULL, started_at INTEGER NOT NULL,
    finished_at INTEGER, status TEXT NOT NULL DEFAULT 'running', detail TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS dockwatch_snapshots (
    source TEXT NOT NULL, revision INTEGER NOT NULL, run_id TEXT NOT NULL, published_at INTEGER NOT NULL,
    PRIMARY KEY (source, revision)
  );
  CREATE TABLE IF NOT EXISTS dockwatch_indicators (
    source TEXT NOT NULL, revision INTEGER NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL, severity TEXT NOT NULL,
    PRIMARY KEY (source, revision, kind, value)
  );
  CREATE TABLE IF NOT EXISTS dockwatch_assertions (
    source TEXT NOT NULL, revision INTEGER NOT NULL, advisory_id TEXT NOT NULL, package_key TEXT NOT NULL,
    withdrawn INTEGER NOT NULL, PRIMARY KEY (source, revision, advisory_id, package_key)
  );
  CREATE TABLE IF NOT EXISTS dockwatch_changes (
    source TEXT NOT NULL, revision INTEGER NOT NULL, kind TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY (source, revision)
  );
  CREATE TABLE IF NOT EXISTS dockwatch_metadata_cache (
    key TEXT PRIMARY KEY, value_json TEXT NOT NULL, fetched_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  );`);
}
