// Custom Dockwatch source persistence (ADR 0018). Versions are immutable and
// the state row is the only mutable part. Version allocation reads max+1 and
// inserts with ON CONFLICT DO NOTHING, retrying on a lost race, so two
// replicas saving the same id can never produce a duplicate version.

import type {
  DockwatchSourcesRepository, SourceMode, SourceStateRow, SourceVersionRow,
} from '../../../contracts/outbound/dockwatch-sources.js';
import type { SqlDb } from '../base.js';

type N = number | string;
const num = (v: N): number => Number(v);
const MAX_DEFINITION_BYTES = 64 * 1024;
/** Bounded retries under contention between replicas; each retry re-reads max. */
const MAX_VERSION_ATTEMPTS = 64;

interface VersionRaw { id: string; version: N; definition_json: string; created_at: N; created_by: string }
const toVersion = (r: VersionRaw): SourceVersionRow => ({
  id: r.id, version: num(r.version), definitionJson: r.definition_json,
  createdAt: num(r.created_at), createdBy: r.created_by,
});

interface StateRaw { id: string; active_version: N | null; mode: string; updated_at: N }
const toState = (r: StateRaw): SourceStateRow => ({
  id: r.id,
  activeVersion: r.active_version === null ? null : num(r.active_version),
  mode: r.mode as SourceMode,
  updatedAt: num(r.updated_at),
});

export function createDockwatchSourcesStore(db: SqlDb): DockwatchSourcesRepository {
  const ensureState = async (id: string, now: number): Promise<void> => {
    await db
      .prepare(
        `INSERT INTO dockwatch_source_state (id, active_version, mode, updated_at) VALUES (?, NULL, 'audit', ?)
         ON CONFLICT DO NOTHING`,
      )
      .run(id, now);
  };

  const saveVersion = async (id: string, definitionJson: string, createdBy: string, now: number): Promise<number> => {
    if (Buffer.byteLength(definitionJson, 'utf8') > MAX_DEFINITION_BYTES) {
      throw new Error(`source definition exceeds ${MAX_DEFINITION_BYTES} bytes`);
    }
    await ensureState(id, now);
    for (let attempt = 0; attempt < MAX_VERSION_ATTEMPTS; attempt++) {
      const row = (await db
        .prepare('SELECT MAX(version) AS v FROM dockwatch_source_versions WHERE id = ?')
        .get(id)) as { v: N | null };
      const next = row.v === null ? 1 : num(row.v) + 1;
      const res = await db
        .prepare(
          `INSERT INTO dockwatch_source_versions (id, version, definition_json, created_at, created_by)
           VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
        )
        .run(id, next, definitionJson, now, createdBy);
      if (res.changes === 1) return next;
    }
    throw new Error(`could not allocate a version for source ${id}`);
  };

  return {
    saveVersion,

    async getVersion(id, version) {
      const r = (await db
        .prepare('SELECT id, version, definition_json, created_at, created_by FROM dockwatch_source_versions WHERE id = ? AND version = ?')
        .get(id, version)) as VersionRaw | undefined;
      return r ? toVersion(r) : null;
    },

    async listVersions(id, limit) {
      const rows = (await db
        .prepare('SELECT id, version, definition_json, created_at, created_by FROM dockwatch_source_versions WHERE id = ? ORDER BY version DESC LIMIT ?')
        .all(id, Math.max(1, Math.floor(limit)))) as VersionRaw[];
      return rows.map(toVersion);
    },

    async getState(id) {
      const r = (await db
        .prepare('SELECT id, active_version, mode, updated_at FROM dockwatch_source_state WHERE id = ?')
        .get(id)) as StateRaw | undefined;
      return r ? toState(r) : null;
    },

    async listStates() {
      const rows = (await db
        .prepare('SELECT id, active_version, mode, updated_at FROM dockwatch_source_state ORDER BY id')
        .all()) as StateRaw[];
      return rows.map(toState);
    },

    async activate(id, version, now) {
      const res = await db
        .prepare(
          `UPDATE dockwatch_source_state SET active_version = ?, updated_at = ?
           WHERE id = ? AND EXISTS (SELECT 1 FROM dockwatch_source_versions WHERE id = ? AND version = ?)`,
        )
        .run(version, now, id, id, version);
      return res.changes === 1;
    },

    async deactivate(id, now) {
      const res = await db
        .prepare('UPDATE dockwatch_source_state SET active_version = NULL, updated_at = ? WHERE id = ?')
        .run(now, id);
      return res.changes === 1;
    },

    async setMode(id, mode, now) {
      const res = await db
        .prepare('UPDATE dockwatch_source_state SET mode = ?, updated_at = ? WHERE id = ?')
        .run(mode, now, id);
      return res.changes === 1;
    },
  };
}
