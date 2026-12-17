// Admin event log for Dockwatch (ADR 0017): one chronological view of feed runs and
// MCP Guard decisions, so an operator can see why a subject is held without reading pod logs.

import type { DockwatchRepository, FeedRunRow } from './contracts/outbound/dockwatch.js';
import type { AssessmentRow, McpGuardRepository } from './contracts/outbound/mcp-guard.js';

export type DockwatchEventLevel = 'ok' | 'info' | 'warn' | 'error';

export interface DockwatchEvent {
  readonly at: number;
  readonly level: DockwatchEventLevel;
  readonly category: 'feed' | 'guard';
  readonly subject: string;
  readonly message: string;
  /** How many consecutive identical events were folded into this one. */
  readonly count: number;
}

const GUARD_LEVEL: Readonly<Record<string, DockwatchEventLevel>> = { admit: 'ok', hold: 'warn', deny: 'error' };
const GUARD_VERB: Readonly<Record<string, string>> = { admit: 'admitted', hold: 'held', deny: 'denied' };

function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

function feedEvent(r: FeedRunRow): DockwatchEvent {
  const base = { category: 'feed' as const, subject: r.source, count: 1 };
  if (r.finishedAt === null) return { ...base, at: r.startedAt, level: 'info', message: 'feed run in progress' };
  const level: DockwatchEventLevel = r.status === 'ok' ? 'ok' : 'error';
  const detail = r.detail.trim();
  return { ...base, at: r.finishedAt, level, message: `${detail || r.status} (took ${duration(r.finishedAt - r.startedAt)})` };
}

function reasonsOf(findingsJson: string): readonly string[] {
  try {
    const parsed = JSON.parse(findingsJson) as { reasons?: unknown };
    return Array.isArray(parsed.reasons) ? parsed.reasons.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

const isAudit = (a: AssessmentRow, reasons: readonly string[]): boolean => a.action === 'admit' && reasons.some((r) => r.startsWith('audit-only:'));

function guardMessage(a: AssessmentRow): string {
  const reasons = reasonsOf(a.findingsJson);
  const verb = (GUARD_VERB[a.action] ?? a.action) + (isAudit(a, reasons) ? ' (audit-only)' : '');
  return reasons.length > 0 ? `${verb}: ${reasons.join(', ')}` : verb;
}

function guardEvent(a: AssessmentRow): DockwatchEvent {
  return { at: a.createdAt, level: isAudit(a, reasonsOf(a.findingsJson)) ? 'warn' : GUARD_LEVEL[a.action] ?? 'info', category: 'guard', subject: a.subjectKey, message: guardMessage(a), count: 1 };
}

/** Folds a run of identical decisions for one subject into the newest one with a count. */
function collapse(events: readonly DockwatchEvent[]): DockwatchEvent[] {
  const lastIndex = new Map<string, number>(); // subject -> index in `out` of its latest guard event
  const out: DockwatchEvent[] = [];
  for (const e of events) { // newest first
    if (e.category === 'guard') {
      const i = lastIndex.get(e.subject);
      const prev = i === undefined ? undefined : out[i];
      if (i !== undefined && prev && prev.message === e.message && prev.level === e.level) {
        out[i] = { ...prev, count: prev.count + e.count };
        continue;
      }
      lastIndex.set(e.subject, out.length);
    }
    out.push(e);
  }
  return out;
}

/** Newest first. Reads more raw rows than `limit` because repeats collapse. */
export async function buildDockwatchEvents(
  dockwatch: Pick<DockwatchRepository, 'listRecentRuns'>,
  guard: Pick<McpGuardRepository, 'listRecentAssessments'>,
  limit: number,
): Promise<readonly DockwatchEvent[]> {
  const fetch = Math.max(limit * 4, 200);
  const [runs, assessments] = await Promise.all([dockwatch.listRecentRuns(fetch), guard.listRecentAssessments(fetch)]);
  const merged = [...runs.map(feedEvent), ...assessments.map(guardEvent)].sort((a, b) => b.at - a.at);
  return collapse(merged).slice(0, limit);
}
