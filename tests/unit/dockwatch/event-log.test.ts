import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createDockwatchStore } from '../../../src/services/database/adapters/dockwatch-store.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import { buildDockwatchEvents } from '../../../src/dockwatch-events.js';
import type { DockwatchRepository } from '../../../src/contracts/outbound/dockwatch.js';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';

describe('dockwatch event log', () => {
  let raw: Database.Database;
  let dw: DockwatchRepository;
  let guard: McpGuardRepository;
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    dw = createDockwatchStore(db);
    guard = createMcpGuardStore(db);
  });
  afterEach(() => raw.close());

  const assess = (id: string, key: string, action: string, reasons: string[], at: number) =>
    guard.insertAssessment({
      id, subjectKey: key, subjectDigest: 'd', generation: 1, verdict: 'clean', action,
      findingsJson: JSON.stringify({ reasons, signals: [], coverage: {} }), createdAt: at,
    } as never);

  it('store lists the newest feed runs first, bounded by limit', async () => {
    for (let i = 1; i <= 5; i++) {
      await dw.startRun({ id: `r${i}`, source: 'certpl:domains', startedAt: i * 100, urlTemplate: 'u' });
      await dw.finishRun(`r${i}`, 'ok', `published ${i}`, i * 100 + 50);
    }
    const runs = await dw.listRecentRuns(3);
    expect(runs.map((r) => r.id)).toEqual(['r5', 'r4', 'r3']);
    expect(runs[0]).toMatchObject({ source: 'certpl:domains', status: 'ok', detail: 'published 5', startedAt: 500, finishedAt: 550 });
  });

  it('store lists the newest assessments first, bounded by limit', async () => {
    await assess('a1', 'mcp_proxy:vault', 'hold', ['awaiting-review'], 10);
    await assess('a2', 'mcp_proxy:vault', 'admit', [], 20);
    const rows = await guard.listRecentAssessments(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ subjectKey: 'mcp_proxy:vault', action: 'admit', createdAt: 20 });
  });

  it('merges feed runs and guard decisions newest first with levels', async () => {
    await dw.startRun({ id: 'r1', source: 'urlhaus:hosts', startedAt: 100, urlTemplate: 'u' });
    await dw.finishRun('r1', 'ok', 'published revision 6', 160);
    await dw.startRun({ id: 'r2', source: 'certpl:domains', startedAt: 200, urlTemplate: 'u' });
    await dw.finishRun('r2', 'failed', 'upstream 503', 230);
    await assess('a1', 'mcp_proxy:vault', 'hold', ['awaiting-review'], 300);
    await assess('a2', 'mcp_proxy:grafana', 'deny', ['deny:indicator-match'], 310);
    const events = await buildDockwatchEvents(dw, guard, 50);
    expect(events.map((e) => [e.category, e.subject, e.level])).toEqual([
      ['guard', 'mcp_proxy:grafana', 'error'],
      ['guard', 'mcp_proxy:vault', 'warn'],
      ['feed', 'certpl:domains', 'error'],
      ['feed', 'urlhaus:hosts', 'ok'],
    ]);
    expect(events[1]?.message).toContain('awaiting-review');
    expect(events[2]?.message).toContain('upstream 503');
    expect(events[3]?.at).toBe(160);
  });

  it('collapses repeated identical guard decisions into one event with a count', async () => {
    for (let i = 0; i < 4; i++) await assess(`a${i}`, 'mcp_proxy:vault', 'hold', ['awaiting-review'], 100 + i);
    await assess('b', 'mcp_proxy:vault', 'admit', [], 200);
    const events = await buildDockwatchEvents(dw, guard, 50);
    const holds = events.filter((e) => e.level === 'warn');
    expect(holds).toHaveLength(1);
    expect(holds[0]?.count).toBe(4);
    expect(holds[0]?.at).toBe(103);
    expect(events[0]?.level).toBe('ok');
  });

  it('shows an audit-only admit as a warning that names what enforcement would have done', async () => {
    await assess('x', 'mcp_proxy:vault', 'admit', ['hold:required-coverage:x', 'audit-only:would-hold'], 300);
    const [e] = await buildDockwatchEvents(dw, guard, 50);
    expect(e?.level).toBe('warn');
    expect(e?.message).toMatch(/^admitted \(audit-only\)/);
    expect(e?.message).toContain('audit-only:would-hold');
  });

  it('shows an unfinished feed run as in progress', async () => {
    await dw.startRun({ id: 'r1', source: 'certpl:domains', startedAt: 100, urlTemplate: 'u' });
    const events = await buildDockwatchEvents(dw, guard, 50);
    expect(events[0]).toMatchObject({ category: 'feed', level: 'info', at: 100 });
    expect(events[0]?.message).toMatch(/running|in progress/i);
  });

  it('survives unparseable findings', async () => {
    await guard.insertAssessment({ id: 'x', subjectKey: 'mcp_proxy:z', subjectDigest: 'd', generation: 1, verdict: 'clean', action: 'hold', findingsJson: 'not-json', createdAt: 5 } as never);
    const events = await buildDockwatchEvents(dw, guard, 50);
    expect(events[0]).toMatchObject({ subject: 'mcp_proxy:z', level: 'warn' });
  });
});
