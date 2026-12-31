// What happens after text from outside (ADR 0024): the tools of each server, who has got such a text, and what they did then.

import type { CallerKey, ChangeCount, ChangeKind, KnownServer, KnownTool, Mark, OutsideTextRepository } from '../../../contracts/outbound/outside-text.js';
import type { SqlDb } from '../base.js';

interface ServerRaw {
  subject_key: string; subject_digest: string; address: string; tools_json: string; outside_text: number | string | null;
  revision: number | string; updated_at: number | string; updated_by: string | null;
}

const answer = (value: number | string | null): boolean | null => (value === null ? null : Number(value) === 1);

const toServer = (r: ServerRaw): KnownServer => ({
  subjectKey: r.subject_key, subjectDigest: r.subject_digest, address: r.address, tools: JSON.parse(r.tools_json) as KnownTool[],
  outsideText: answer(r.outside_text), updatedAt: Number(r.updated_at), updatedBy: r.updated_by, revision: Number(r.revision),
});

export function createOutsideTextStore(db: SqlDb): OutsideTextRepository {
  /** The last day on which old counts were deleted here. */
  let cleaned = 0;
  return {
    async server(subjectKey) {
      const row = (await db.prepare('SELECT * FROM mcp_server_tools WHERE subject_key = ?').get(subjectKey)) as ServerRaw | undefined;
      return row ? toServer(row) : null;
    },

    async servers() {
      return ((await db.prepare('SELECT * FROM mcp_server_tools ORDER BY subject_key').all()) as ServerRaw[]).map(toServer);
    },

    async bringsOutsideText(subjectKey) {
      const row = (await db.prepare('SELECT outside_text FROM mcp_server_tools WHERE subject_key = ?').get(subjectKey)) as Pick<ServerRaw, 'outside_text'> | undefined;
      return answer(row?.outside_text ?? null);
    },

    async saveServer(s) {
      const outside = s.outsideText === null ? null : Number(s.outsideText);
      const values = [s.subjectDigest, s.address, JSON.stringify(s.tools), outside, s.updatedAt, s.updatedBy];
      const { changes } = s.revision === 0
        ? await db
          .prepare(
            `INSERT INTO mcp_server_tools (subject_digest, address, tools_json, outside_text, updated_at, updated_by, subject_key, revision)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1) ON CONFLICT DO NOTHING`,
          )
          .run(...values, s.subjectKey)
        : await db
          .prepare(
            `UPDATE mcp_server_tools
                SET subject_digest = ?, address = ?, tools_json = ?, outside_text = ?, updated_at = ?, updated_by = ?, revision = revision + 1
              WHERE subject_key = ? AND revision = ?`,
          )
          .run(...values, s.subjectKey, s.revision);
      return changes > 0;
    },

    async mark(caller: CallerKey, { source, expiresAt }: Mark) {
      // Results can arrive out of order. The latest one counts.
      await db
        .prepare(
          `INSERT INTO mcp_outside_text (profile, agent, token_id, source, expires_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(profile, agent, token_id) DO UPDATE SET source = excluded.source, expires_at = excluded.expires_at
            WHERE excluded.expires_at >= mcp_outside_text.expires_at`,
        )
        .run(caller.profile, caller.agent, caller.tokenId, source, expiresAt);
    },

    async marked(caller, now) {
      const row = (await db
        .prepare('SELECT source, expires_at FROM mcp_outside_text WHERE profile = ? AND agent = ? AND token_id = ? AND expires_at > ?')
        .get(caller.profile, caller.agent, caller.tokenId, now)) as { source: string; expires_at: number | string } | undefined;
      return row ? { source: row.source, expiresAt: Number(row.expires_at) } : null;
    },

    async count({ day, source, tool, kind }, keepSince) {
      await db
        .prepare(
          `INSERT INTO mcp_change_counts (day, source, tool, kind, calls) VALUES (?, ?, ?, ?, 1)
           ON CONFLICT(day, source, tool, kind) DO UPDATE SET calls = mcp_change_counts.calls + 1`,
        )
        .run(day, source, tool, kind);
      if (day === cleaned) return;
      await db.prepare('DELETE FROM mcp_change_counts WHERE day < ?').run(keepSince);
      cleaned = day;
    },

    async counts(since) {
      const rows = (await db
        .prepare('SELECT day, source, tool, kind, calls FROM mcp_change_counts WHERE day >= ? ORDER BY day DESC, source, tool, kind')
        .all(since)) as { day: number | string; source: string; tool: string; kind: string; calls: number | string }[];
      return rows.map((r): ChangeCount => ({ day: Number(r.day), source: r.source, tool: r.tool, kind: r.kind as ChangeKind, calls: Number(r.calls) }));
    },
  };
}
