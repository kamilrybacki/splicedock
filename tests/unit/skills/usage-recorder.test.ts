// SkillUsageRecorder: counts SKILL.md reads, flushes additive deltas, merges
// pending (unflushed) counts into its read model, and feeds Prometheus.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { createPrometheusMetrics } from '../../../src/services/metrics/adapters/prometheus/index.js';
import { SkillUsageRecorder } from '../../../src/services/skills/usage.js';

const HOUR = 3_600_000;
const T0 = 500 * HOUR + 1000;

describe('SkillUsageRecorder', () => {
  let store: SplicedockStore;
  let now: number;
  const make = (metrics = createPrometheusMetrics()): SkillUsageRecorder =>
    new SkillUsageRecorder({ store, metrics, now: () => now, flushMs: 0 });

  beforeEach(async () => { store = await SplicedockStore.open(':memory:'); now = T0; });
  afterEach(async () => { await store.close?.(); });

  it('counts reads in the read model before any flush', async () => {
    const rec = make();
    rec.record({ skill: 'alpha', profile: 'dev', outcome: 'ok' });
    rec.record({ skill: 'alpha', profile: 'dev', outcome: 'ok' });
    const stats = await rec.stats();
    expect(stats.get('alpha')).toEqual({ reads24h: 2, lastRead: T0 });
  });

  it('does not count failed reads towards usage but still exposes them in Prometheus', async () => {
    const metrics = createPrometheusMetrics();
    const rec = make(metrics);
    rec.record({ skill: 'alpha', profile: 'dev', outcome: 'not_found' });
    expect((await rec.stats()).size).toBe(0);
    expect(await metrics.registry.metrics()).toMatch(
      /splicedock_skill_reads_total\{skill="alpha",profile="dev",outcome="not_found",via="resource",service="splicedock"\} 1/,
    );
  });

  it('maps an unknown skill to the fixed "unknown" label, never the raw URI', async () => {
    const metrics = createPrometheusMetrics();
    const rec = make(metrics);
    rec.record({ skill: undefined, profile: 'dev', outcome: 'not_found' });
    const out = await metrics.registry.metrics();
    expect(out).toContain('skill="unknown"');
  });

  it('flushes to the store and sums two recorders (two replicas)', async () => {
    const a = make();
    const b = make();
    a.record({ skill: 'alpha', profile: 'dev', outcome: 'ok' });
    b.record({ skill: 'alpha', profile: 'ops', outcome: 'ok' });
    b.record({ skill: 'beta', profile: 'ops', outcome: 'ok' });
    await a.flush();
    await b.flush();
    const stats = await a.stats();
    expect(stats.get('alpha')?.reads24h).toBe(2);
    expect(stats.get('beta')?.reads24h).toBe(1);
  });

  it('does not double count after a flush (pending is cleared)', async () => {
    const rec = make();
    rec.record({ skill: 'alpha', profile: 'dev', outcome: 'ok' });
    await rec.flush();
    expect((await rec.stats()).get('alpha')?.reads24h).toBe(1);
  });

  it('keeps pending counts when the store write fails and retries next flush', async () => {
    const rec = make();
    rec.record({ skill: 'alpha', profile: 'dev', outcome: 'ok' });
    const real = store.addSkillUsage.bind(store);
    store.addSkillUsage = async () => { throw new Error('db down'); };
    await rec.flush();
    store.addSkillUsage = real;
    await rec.flush();
    expect((await rec.stats()).get('alpha')?.reads24h).toBe(1);
  });

  it('excludes reads older than 24 hours', async () => {
    const rec = make();
    rec.record({ skill: 'alpha', profile: 'dev', outcome: 'ok' });
    await rec.flush();
    now = T0 + 25 * HOUR;
    expect((await rec.stats()).get('alpha')).toBeUndefined();
  });

  it('ranks top skills by reads', async () => {
    const rec = make();
    for (let i = 0; i < 3; i++) rec.record({ skill: 'b', profile: 'p', outcome: 'ok' });
    rec.record({ skill: 'a', profile: 'p', outcome: 'ok' });
    const top = await rec.top(1);
    expect(top).toEqual([{ skill: 'b', reads24h: 3, lastRead: T0 }]);
  });
});
