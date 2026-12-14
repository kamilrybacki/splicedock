import type { Projection, ReplayProjectionRepository } from '../../../contracts/outbound/replay-projection.js';
import type { SqlDb } from '../base.js';

interface Raw {
  tool: string; phase: string; seq: number | string; kind: string; method: string;
  target: string; body_digest: string; bytes: number | string;
}

export function createReplayProjectionStore(db: SqlDb): ReplayProjectionRepository {
  return {
    async record(profile, runId, rows, now, ttlMs) {
      for (const r of rows) {
        await db
          .prepare(
            `INSERT INTO mcp_replay_projections
               (profile, run_id, phase, seq, tool, kind, method, target, body_digest, bytes, created_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(profile, run_id, phase, seq) DO NOTHING`,
          )
          .run(profile, runId, r.phase, r.seq, r.tool, r.kind, r.method, r.target, r.bodyDigest, r.bytes, now, now + ttlMs);
      }
    },

    async listByRun(profile, runId, now) {
      const rows = (await db
        .prepare(
          `SELECT tool, phase, seq, kind, method, target, body_digest, bytes FROM mcp_replay_projections
           WHERE profile = ? AND run_id = ? AND expires_at > ? ORDER BY phase DESC, seq ASC`,
        )
        .all(profile, runId, now)) as Raw[];
      return rows.map((r): Projection => ({
        tool: r.tool, phase: r.phase as Projection['phase'], seq: Number(r.seq), kind: r.kind as Projection['kind'],
        method: r.method, target: r.target, bodyDigest: r.body_digest, bytes: Number(r.bytes),
      }));
    },

    async purgeExpired(now) {
      const r = await db.prepare('DELETE FROM mcp_replay_projections WHERE expires_at <= ?').run(now);
      return Number((r as { changes?: number }).changes ?? 0);
    },
  };
}
