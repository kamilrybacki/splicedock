import { setLogSink } from '../../src/common/logger.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/config-file.js';
import type { CallerIdentity } from '../../src/common/request/context.js';
import type { SplicedockConfig } from '../../src/config/types.js';
import { createBreaker } from '../../src/create-observers.js';
import { SplicedockStore } from '../../src/services/database/adapters/store.js';
import { createPrometheusMetrics, type PrometheusMetrics } from '../../src/services/metrics/adapters/prometheus/index.js';

const HEAD = `server:
  port: 8788
  admin_port: 8789
  admin_token_env: SPLICEDOCK_ADMIN_TOKEN
`;
const TAIL = `profiles: {}
tools: []
`;

function configWith(section: string): SplicedockConfig {
  return parseConfig(`${HEAD}${section}${TAIL}`, {});
}

const caller: CallerIdentity = { profile: 'ops', tokenId: 'tok-1', authenticated: true };

type Metric = { get(): Promise<{ values: { labels: Record<string, unknown>; value: number; metricName?: string }[] }> };

async function samples(metric: Metric): Promise<Record<string, unknown>[]> {
  return (await metric.get()).values.map(v => ({ ...v.labels, value: v.value }));
}

describe('create-observers', () => {
  let store: SplicedockStore;
  let metrics: PrometheusMetrics;

  beforeEach(async () => {
    setLogSink(() => {});
    store = await SplicedockStore.open(':memory:');
    metrics = createPrometheusMetrics();
  });

  afterEach(async () => {
    await store.close();
  });

  describe('createBreaker', () => {
    const breakerYaml = (extra: string) => configWith(`  breaker:\n    deny_threshold: 1\n    cooldown_seconds: 60\n${extra}`);
    const value = async (metric: Metric, labels: Record<string, string> = {}) =>
      (await samples(metric)).find(s => Object.entries(labels).every(([k, v]) => s[k] === v))?.['value'];

    it('builds the breaker on the consent database from server.breaker', async () => {
      const breaker = await createBreaker(store, breakerYaml('    mode: enforce\n'), metrics);
      expect(breaker.db).toBe(store.consentDatabase());
      expect(breaker.config).toMatchObject({ enabled: true, mode: 'enforce', deny_threshold: 1, cooldown_seconds: 60 });
    });

    it('counts an enforced trip as a transition event and raises the state gauge to 2', async () => {
      const breaker = await createBreaker(store, breakerYaml('    mode: enforce\n'), metrics);
      await breaker.record(caller, true);
      expect(await value(metrics.breakerEvents, { event: 'transition', scope: 'global' })).toBe(1);
      expect(await value(metrics.breakerTransitions, { scope: 'global', to: 'open' })).toBe(1);
      expect(await value(metrics.breakerState, { scope: 'global' })).toBe(2);
      expect(await samples(metrics.breakerWouldTrip)).toEqual([]);
    });

    it('in observe mode reports a would_trip instead of a transition, with the same gauge', async () => {
      const breaker = await createBreaker(store, breakerYaml('    mode: observe\n'), metrics);
      await breaker.record(caller, true);
      expect(await value(metrics.breakerEvents, { event: 'would_trip', scope: 'global' })).toBe(1);
      expect(await value(metrics.breakerWouldTrip, { scope: 'global' })).toBe(1);
      expect(await value(metrics.breakerEvents, { event: 'transition' })).toBeUndefined();
      expect(await value(metrics.breakerState, { scope: 'global' })).toBe(2);
    });

    it('maps half_open to 1 and a manual reset (closed) to 0', async () => {
      const breaker = await createBreaker(store, breakerYaml('    mode: enforce\n'), metrics);
      const t0 = Date.now();
      await breaker.record(caller, true, t0);
      await breaker.record(caller, false, t0 + 61_000);
      expect(await value(metrics.breakerTransitions, { scope: 'global', to: 'half_open' })).toBe(1);
      expect(await value(metrics.breakerState, { scope: 'global' })).toBe(1);

      expect(await breaker.control('global', false, 'operator')).toBe(true);
      expect(await value(metrics.breakerTransitions, { scope: 'global', to: 'closed' })).toBe(1);
      expect(await value(metrics.breakerState, { scope: 'global' })).toBe(0);
    });

    it('counts a forced escalation by scope and in the escalation total, without touching the state gauge', async () => {
      const breaker = await createBreaker(store, breakerYaml('    mode: enforce\n'), metrics);
      await breaker.record(caller, true);
      expect(await breaker.force(caller, 'gh_cli', ['pr', 'merge'])).toBe(true);
      expect(await value(metrics.breakerEvents, { event: 'forced', scope: 'configured' })).toBe(1);
      expect(await value(metrics.breakerForced, { scope: 'configured' })).toBe(1);
      expect(await samples(metrics.breakerEscalations)).toEqual([{ value: 1 }]);
      expect(await value(metrics.breakerState, { scope: 'configured' })).toBeUndefined();
    });

    it('does not force a read-only command listed in read_allowlist: the probes are wired', async () => {
      const breaker = await createBreaker(
        store,
        breakerYaml('    mode: enforce\n    read_allowlist:\n      - tool: gh\n        argv: [pr, list]\n'),
        metrics,
      );
      await breaker.record(caller, true);
      expect(await breaker.force(caller, 'gh', ['pr', 'list'])).toBe(false);
      expect(await samples(metrics.breakerForced)).toEqual([]);
      expect(await breaker.force(caller, 'gh', ['pr', 'merge'])).toBe(true);
    });

    it('rejects an allowlist entry the builtin probes cannot prove read-only', async () => {
      await expect(
        createBreaker(store, breakerYaml('    mode: enforce\n    read_allowlist:\n      - tool: gh\n        argv: [api, /repos]\n'), metrics),
      ).rejects.toThrow('unsupported breaker read exemption');
    });

    it('stays silent when the breaker is disabled', async () => {
      const breaker = await createBreaker(store, configWith('  breaker:\n    enabled: false\n    deny_threshold: 1\n'), metrics);
      await breaker.record(caller, true);
      expect(await breaker.force(caller, 'gh_cli', ['pr', 'merge'])).toBe(false);
      expect(await samples(metrics.breakerEvents)).toEqual([]);
      expect(await samples(metrics.breakerState)).toEqual([]);
    });
  });
});
