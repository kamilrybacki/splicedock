// Bounded recent audit_events persistence for the WebUI Overview / Audit feed.
// Never persists argument values — only the same metadata as AuditEntry.

import type { AuditEventRow } from '../../../contracts/outbound/repositories.js';
import type { SqlDb } from '../base.js';

interface AuditEventDbRow {
  ts: number | bigint;
  tool: string;
  decision: string;
  rule: string | null;
  argv_len: number | bigint;
  request_id: string | null;
}

function toDecision(raw: string): AuditEventRow['decision'] {
  if (raw === 'deny' || raw === 'approval') return raw;
  return 'allow';
}

export async function appendAuditEvents(db: SqlDb, entries: readonly AuditEventRow[]): Promise<void> {
  if (entries.length === 0) return;
  await db.transaction(async () => {
    const stmt = db.prepare(
      'INSERT INTO audit_events (ts, tool, decision, rule, argv_len, request_id) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (const e of entries) {
      await stmt.run(e.ts, e.tool, e.decision, e.rule ?? null, e.argv_len, e.request_id ?? null);
    }
  })();
}

export async function listAuditEvents(
  db: SqlDb,
  limit: number,
  opts: { tool?: string; decision?: 'allow' | 'deny' | 'approval' } = {},
): Promise<AuditEventRow[]> {
  const safeLimit = Math.max(1, Math.min(2000, Math.floor(limit)));
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (opts.tool !== undefined) {
    clauses.push('tool = ?');
    params.push(opts.tool);
  }
  if (opts.decision !== undefined) {
    clauses.push('decision = ?');
    params.push(opts.decision);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')} ` : '';
  params.push(safeLimit);
  const rows = (await db
    .prepare(`SELECT ts, tool, decision, rule, argv_len, request_id FROM audit_events ${where}ORDER BY ts DESC, id DESC LIMIT ?`)
    .all(...params)) as AuditEventDbRow[];
  return rows.map((r) => ({
    ts: Number(r.ts),
    tool: r.tool,
    decision: toDecision(r.decision),
    ...(r.rule === null ? {} : { rule: r.rule }),
    argv_len: Number(r.argv_len),
    ...(r.request_id === null ? {} : { request_id: r.request_id }),
  }));
}

export async function pruneAuditEvents(db: SqlDb, keepLatest: number): Promise<void> {
  const keep = Math.max(0, Math.floor(keepLatest));
  await db
    .prepare(
      `DELETE FROM audit_events WHERE id NOT IN (
         SELECT id FROM audit_events ORDER BY ts DESC, id DESC LIMIT ?
       )`,
    )
    .run(keep);
}
