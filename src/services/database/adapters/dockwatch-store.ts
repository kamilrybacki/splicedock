// Dockwatch persistence (ADR 0017). Lease and publish are plain conditional
// SQL so SQLite and Postgres behave identically; publish runs in one
// transaction, so a failure mid-way leaves the previous snapshot current.

import type {
  AssertionInput, ChangeRow, DockwatchRepository, FeedRunRow, IndicatorInput, SnapshotRow,
} from '../../../contracts/outbound/dockwatch.js';
import type { SqlDb } from '../base.js';
import { runSweepExclusive } from '../sweep/lock.js';

type N = number | string;
const num = (v: N): number => Number(v);
const FIND_CHUNK = 500;
/** Bound parameters per bulk INSERT: under Postgres' 65535 and SQLite's 32766 (3.32+) variable limits. */
const MAX_PARAMS = 30_000;
/** Results of feed runs older than this are deleted. */
const RUN_HISTORY_MS = 30 * 24 * 3_600_000;
/** Snapshots removed per call: a database that never deleted any is cleaned over several refreshes. */
const PRUNE_SNAPSHOTS = 100;
/** Rows per DELETE, with a pause in between: a statement on SQLite stops the whole process while it runs. */
const PRUNE_ROWS = 5_000;
const PRUNE_PAUSE_MS = 20;
const PRUNED_TABLES = [
  ['dockwatch_indicators', 'source, revision, kind, value'],
  ['dockwatch_assertions', 'source, revision, advisory_id, package_key'],
] as const;

interface SnapRaw { source: string; revision: N; run_id: string; published_at: N }
const toSnap = (r: SnapRaw): SnapshotRow => ({
  source: r.source, revision: num(r.revision), runId: r.run_id, publishedAt: num(r.published_at),
});

/** Deletes the rows of one snapshot in steps, then the snapshot: a cleanup that was cut short finds it again. */
async function deleteSnapshot(db: SqlDb, source: string, revision: N, step: (rows: number) => Promise<void>): Promise<void> {
  for (const [table, key] of PRUNED_TABLES) {
    const some = db.prepare(`DELETE FROM ${table} WHERE (${key}) IN (SELECT ${key} FROM ${table} WHERE source = ? AND revision = ? LIMIT ?)`);
    for (let removed = PRUNE_ROWS; removed === PRUNE_ROWS;) {
      removed = (await some.run(source, revision, PRUNE_ROWS)).changes;
      await step(removed);
    }
  }
  await db.prepare('DELETE FROM dockwatch_snapshots WHERE source = ? AND revision = ?').run(source, revision);
}

export function createDockwatchStore(db: SqlDb): DockwatchRepository {
  const currentSnapshot = async (source: string): Promise<SnapshotRow | null> => {
    const r = (await db
      .prepare('SELECT * FROM dockwatch_snapshots WHERE source = ? ORDER BY revision DESC LIMIT 1')
      .get(source)) as SnapRaw | undefined;
    return r ? toSnap(r) : null;
  };

  const takeLease = async (source: string, holder: string, ttlMs: number, now: number): Promise<boolean> => {
    // Insert if free; otherwise take over only our own lease or an expired one.
    const res = await db
      .prepare(
        `INSERT INTO dockwatch_leases (source, holder, expires_at) VALUES (?, ?, ?)
         ON CONFLICT(source) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at
         WHERE dockwatch_leases.holder = excluded.holder OR dockwatch_leases.expires_at <= ?`,
      )
      .run(source, holder, now + ttlMs, now);
    return res.changes === 1;
  };

  /** Multi-row INSERT in chunks (a 400k-row feed one row at a time holds the lease lock for minutes). Duplicates are ignored. */
  const insertChunked = async (
    head: string,
    width: number,
    rows: ReadonlyArray<ReadonlyArray<string | number>>,
  ): Promise<void> => {
    const perChunk = Math.floor(MAX_PARAMS / width);
    const marks = `(${Array.from({ length: width }, () => '?').join(', ')})`;
    for (let i = 0; i < rows.length; i += perChunk) {
      const chunk = rows.slice(i, i + perChunk);
      await db.prepare(`${head} ${chunk.map(() => marks).join(', ')} ON CONFLICT DO NOTHING`).run(...chunk.flat());
    }
  };

  return {
    async listRecentRuns(limit) {
      const rows = (await db
        .prepare('SELECT id, source, started_at, finished_at, status, detail FROM dockwatch_feed_runs ORDER BY started_at DESC, id DESC LIMIT ?')
        .all(Math.max(1, Math.floor(limit)))) as Array<{ id: string; source: string; started_at: N; finished_at: N | null; status: string; detail: string }>;
      return rows.map((r): FeedRunRow => ({
        id: r.id, source: r.source, startedAt: num(r.started_at),
        finishedAt: r.finished_at === null ? null : num(r.finished_at), status: r.status, detail: r.detail,
      }));
    },

    acquireLease: takeLease,
    currentSnapshot,

    async releaseLease(source, holder) {
      await db.prepare('DELETE FROM dockwatch_leases WHERE source = ? AND holder = ?').run(source, holder);
    },

    async startRun(r) {
      await db.prepare('DELETE FROM dockwatch_feed_runs WHERE started_at < ?').run(r.startedAt - RUN_HISTORY_MS);
      await db
        .prepare('INSERT INTO dockwatch_feed_runs (id, source, url_template, started_at) VALUES (?, ?, ?, ?)')
        .run(r.id, r.source, r.urlTemplate, r.startedAt);
    },

    async finishRun(id, status, detail, now) {
      await db
        .prepare('UPDATE dockwatch_feed_runs SET status = ?, detail = ?, finished_at = ? WHERE id = ?')
        .run(status, detail, now, id);
    },

    async publishSnapshot(input, leaseTtlMs) {
      return db.transaction(async () => {
        // Re-assert the lease inside the transaction: an expired/stolen lease aborts the publish.
        const holds = await db
          .prepare('UPDATE dockwatch_leases SET expires_at = ? WHERE source = ? AND holder = ? AND expires_at > ?')
          .run(input.now + leaseTtlMs, input.source, input.holder, input.now);
        if (holds.changes === 0) return null;
        const prev = await currentSnapshot(input.source);
        const revision = (prev?.revision ?? 0) + 1;
        await db
          .prepare('INSERT INTO dockwatch_snapshots (source, revision, run_id, published_at) VALUES (?, ?, ?, ?)')
          .run(input.source, revision, input.runId, input.now);
        await insertChunked(
          'INSERT INTO dockwatch_indicators (source, revision, kind, value, severity) VALUES',
          5,
          input.indicators.map((i) => [input.source, revision, i.kind, i.value, i.severity] as const),
        );
        await insertChunked(
          'INSERT INTO dockwatch_assertions (source, revision, advisory_id, package_key, withdrawn) VALUES',
          5,
          input.assertions.map((a) => [input.source, revision, a.advisoryId, a.packageKey, a.withdrawn ? 1 : 0] as const),
        );
        await db
          .prepare('INSERT INTO dockwatch_changes (source, revision, kind, created_at) VALUES (?, ?, ?, ?)')
          .run(input.source, revision, 'snapshot', input.now);
        return { source: input.source, revision, runId: input.runId, publishedAt: input.now };
      })();
    },

    async listIndicators(source, revision) {
      const rows = (await db
        .prepare('SELECT kind, value, severity FROM dockwatch_indicators WHERE source = ? AND revision = ? ORDER BY kind, value')
        .all(source, revision)) as IndicatorInput[];
      return rows.map((r) => ({ kind: r.kind, value: r.value, severity: r.severity }));
    },

    async countIndicatorsByKind(source, revision) {
      const rows = (await db
        .prepare('SELECT kind, COUNT(*) AS cnt FROM dockwatch_indicators WHERE source = ? AND revision = ? GROUP BY kind')
        .all(source, revision)) as { kind: string; cnt: N }[];
      const acc: Record<string, number> = {};
      for (const r of rows) acc[r.kind] = num(r.cnt);
      return acc;
    },

    async findIndicators(source, revision, kind, values) {
      const out: IndicatorInput[] = [];
      const unique = [...new Set(values)];
      for (let i = 0; i < unique.length; i += FIND_CHUNK) {
        const chunk = unique.slice(i, i + FIND_CHUNK);
        const marks = chunk.map(() => '?').join(',');
        const rows = (await db
          .prepare(`SELECT kind, value, severity FROM dockwatch_indicators WHERE source = ? AND revision = ? AND kind = ? AND value IN (${marks})`)
          .all(source, revision, kind, ...chunk)) as IndicatorInput[];
        for (const r of rows) out.push({ kind: r.kind, value: r.value, severity: r.severity });
      }
      return out;
    },

    async listAssertions(source, revision) {
      const rows = (await db
        .prepare(
          'SELECT advisory_id, package_key, withdrawn FROM dockwatch_assertions WHERE source = ? AND revision = ? ORDER BY advisory_id, package_key',
        )
        .all(source, revision)) as { advisory_id: string; package_key: string; withdrawn: N }[];
      const out: AssertionInput[] = rows.map((r) => ({
        advisoryId: r.advisory_id, packageKey: r.package_key, withdrawn: num(r.withdrawn) === 1,
      }));
      return out;
    },

    async changesSince(source, afterRevision, limit) {
      const rows = (await db
        .prepare('SELECT * FROM dockwatch_changes WHERE source = ? AND revision > ? ORDER BY revision LIMIT ?')
        .all(source, afterRevision, limit)) as { source: string; revision: N; kind: string; created_at: N }[];
      const out: ChangeRow[] = rows.map((r) => ({
        source: r.source, revision: num(r.revision), kind: r.kind, createdAt: num(r.created_at),
      }));
      return out;
    },

    async pruneSnapshots(keep) {
      const removed = await runSweepExclusive(db, 'oldFeedSnapshots', async () => {
        const old = (await db
          .prepare(
            `SELECT s.source, s.revision FROM dockwatch_snapshots s
              WHERE s.revision <= (SELECT MAX(m.revision) FROM dockwatch_snapshots m WHERE m.source = s.source) - ?
              ORDER BY s.source, s.revision LIMIT ?`,
          )
          .all(keep, PRUNE_SNAPSHOTS)) as { source: string; revision: N }[];
        let sincePause = 0;
        const step = async (rows: number): Promise<void> => {
          sincePause += rows;
          if (sincePause < PRUNE_ROWS) return;
          sincePause = 0;
          await new Promise<void>((resolve) => { setTimeout(resolve, PRUNE_PAUSE_MS); });
        };
        for (const { source, revision } of old) await deleteSnapshot(db, source, revision, step);
        return old.length;
      });
      return removed ?? 0;
    },

    async putMetadata(key, valueJson, fetchedAt, expiresAt) {
      await db
        .prepare(
          `INSERT INTO dockwatch_metadata_cache (key, value_json, fetched_at, expires_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, fetched_at = excluded.fetched_at, expires_at = excluded.expires_at`,
        )
        .run(key, valueJson, fetchedAt, expiresAt);
    },

    async getMetadata(key, now) {
      const r = (await db.prepare('SELECT value_json, expires_at FROM dockwatch_metadata_cache WHERE key = ?').get(key)) as
        | { value_json: string; expires_at: N } | undefined;
      return r && num(r.expires_at) > now ? r.value_json : null;
    },
  };
}
