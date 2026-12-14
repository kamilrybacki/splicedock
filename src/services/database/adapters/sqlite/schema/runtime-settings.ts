import type { SqlDb } from '../../../base.js';

/** Runtime feature toggles (admin UI). Idempotent; additive only. */
export async function migrateRuntimeSettings(db: SqlDb): Promise<void> {
  await db.exec(`CREATE TABLE IF NOT EXISTS runtime_settings (
    key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL
  );`);
}
