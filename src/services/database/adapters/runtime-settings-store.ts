// Runtime settings persistence: one row per key, last write wins (a toggle is idempotent).

import type { RuntimeSettingRow, RuntimeSettingsRepository } from '../../../contracts/outbound/runtime-settings.js';
import type { SqlDb } from '../base.js';

interface Raw { key: string; value: string; updated_at: number | string; updated_by: string }

export function createRuntimeSettingsStore(db: SqlDb): RuntimeSettingsRepository {
  return {
    async get(key: string): Promise<RuntimeSettingRow | null> {
      const r = (await db.prepare('SELECT key, value, updated_at, updated_by FROM runtime_settings WHERE key = ?').get(key)) as Raw | undefined;
      return r ? { key: r.key, value: r.value, updatedAt: Number(r.updated_at), updatedBy: r.updated_by } : null;
    },
    async set(key, value, updatedBy, now): Promise<void> {
      await db.prepare(
        'INSERT INTO runtime_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by',
      ).run(key, value, now, updatedBy);
    },
    async delete(key): Promise<void> {
      await db.prepare('DELETE FROM runtime_settings WHERE key = ?').run(key);
    },
  };
}
