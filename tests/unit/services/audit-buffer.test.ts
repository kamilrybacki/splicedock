import { describe, it, expect } from 'vitest';
import { AuditBuffer, type AuditEntry } from '../../../src/services/audit/base.js';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';

function mk(tool: string, decision: 'allow' | 'deny', extras: Partial<AuditEntry> = {}): AuditEntry {
  return {
    ts: Date.now(),
    tool,
    decision,
    argv_len: 2,
    ...extras,
  };
}

describe('AuditBuffer', () => {
  it('recent returns newest first', () => {
    const buf = new AuditBuffer(10);
    buf.push(mk('a', 'allow'));
    buf.push(mk('b', 'deny'));
    buf.push(mk('c', 'allow'));
    const out = buf.recent(10);
    expect(out.map(e => e.tool)).toEqual(['c', 'b', 'a']);
  });

  it('respects the capacity and drops oldest', () => {
    const buf = new AuditBuffer(3);
    buf.push(mk('a', 'allow'));
    buf.push(mk('b', 'allow'));
    buf.push(mk('c', 'allow'));
    buf.push(mk('d', 'allow'));
    expect(buf.length).toBe(3);
    const out = buf.recent(10);
    expect(out.map(e => e.tool)).toEqual(['d', 'c', 'b']);
  });

  it('filters by tool and decision', () => {
    const buf = new AuditBuffer(10);
    buf.push(mk('a', 'allow'));
    buf.push(mk('b', 'deny', { rule: 'deny_subcommands' }));
    buf.push(mk('a', 'deny', { rule: 'allow_subcommands' }));
    buf.push(mk('b', 'allow'));
    expect(buf.recent(10, { tool: 'a' }).length).toBe(2);
    expect(buf.recent(10, { decision: 'deny' }).length).toBe(2);
    expect(buf.recent(10, { tool: 'a', decision: 'deny' }).length).toBe(1);
  });

  it('limit caps the output count', () => {
    const buf = new AuditBuffer(10);
    for (let i = 0; i < 5; i++) buf.push(mk(`t${i}`, 'allow'));
    expect(buf.recent(3).length).toBe(3);
  });

  it('subscribers receive every push', () => {
    const buf = new AuditBuffer(10);
    const seen: string[] = [];
    const unsubscribe = buf.subscribe(e => seen.push(e.tool));
    buf.push(mk('a', 'allow'));
    buf.push(mk('b', 'deny'));
    unsubscribe();
    buf.push(mk('c', 'allow'));
    expect(seen).toEqual(['a', 'b']);
  });

  it('listener errors do not block producers', () => {
    const buf = new AuditBuffer(10);
    buf.subscribe(() => { throw new Error('boom'); });
    expect(() => buf.push(mk('a', 'allow'))).not.toThrow();
    expect(buf.length).toBe(1);
  });

  it('survives empty buffer reads', () => {
    const buf = new AuditBuffer(10);
    expect(buf.recent(5)).toEqual([]);
  });
});

describe('AuditBuffer persistence', () => {
  it('hydrates recent entries across restart without firing SSE listeners', async () => {
    const store = await SplicedockStore.open(':memory:');
    const first = new AuditBuffer(50, store, 0);
    await first.start();
    first.push(mk('grafana', 'allow', { ts: 1000, rule: 'query_prometheus', argv_len: 2, request_id: 'r1' }));
    first.push(mk('vault', 'deny', { ts: 2000, rule: 'args_policy.secret', argv_len: 1, request_id: 'r2' }));
    await first.stop();

    const second = new AuditBuffer(50, store, 0);
    const live: AuditEntry[] = [];
    second.subscribe(e => live.push(e));
    await second.start();

    expect(live).toEqual([]);
    const recent = second.recent(10);
    expect(recent.map(e => [e.tool, e.decision, e.rule])).toEqual([
      ['vault', 'deny', 'args_policy.secret'],
      ['grafana', 'allow', 'query_prometheus'],
    ]);
    await second.stop();
    await store.close();
  });

  it('recentCluster merges entries written by sibling replicas and filters by tool/decision', async () => {
    const store = await SplicedockStore.open(':memory:');
    const podA = new AuditBuffer(50, store, 0);
    const podB = new AuditBuffer(50, store, 0);
    await podA.start();
    await podB.start();

    podA.push(mk('grafana', 'allow', { ts: 1000, rule: 'list_dashboards' }));
    await podA.flush();
    podB.push(mk('argocd', 'deny', { ts: 2000, rule: 'mcp_guard.blocked' }));

    const all = await podB.recentCluster(10);
    expect(all.map(e => e.tool)).toEqual(['argocd', 'grafana']);

    const denies = await podB.recentCluster(10, { decision: 'deny' });
    expect(denies.map(e => e.tool)).toEqual(['argocd']);

    const grafanaOnly = await podB.recentCluster(10, { tool: 'grafana' });
    expect(grafanaOnly.map(e => e.rule)).toEqual(['list_dashboards']);

    await podA.stop();
    await podB.stop();
    await store.close();
  });

  it('prunes old rows to keepLatest', async () => {
    const store = await SplicedockStore.open(':memory:');
    await store.appendAuditEvents([
      mk('t1', 'allow', { ts: 1 }),
      mk('t2', 'allow', { ts: 2 }),
      mk('t3', 'allow', { ts: 3 }),
      mk('t4', 'allow', { ts: 4 }),
    ]);
    await store.pruneAuditEvents(2);
    const kept = await store.listAuditEvents(10);
    expect(kept.map(e => e.tool)).toEqual(['t4', 't3']);
    await store.close();
  });
});
