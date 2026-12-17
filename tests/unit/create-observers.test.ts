import { setLogSink } from '../../src/common/logger.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseConfig } from '../../src/config-file.js';
import type { CallerIdentity } from '../../src/common/request/context.js';
import type { SplicedockConfig } from '../../src/config/types.js';
import { createBreaker, createShadow } from '../../src/create-observers.js';
import type { Env } from '../../src/env-config.js';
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

  describe('createShadow', () => {
    const shadowOn = configWith('  shadow:\n    enabled: true\n    sample_rate: 1\n');
    const submit = (shadow: Awaited<ReturnType<typeof createShadow>>, decision = 'allow') =>
      shadow.submit({ tool: 'gh_cli', profile: 'ops', argv: ['pr', 'list'], cwd: '/work' }, decision);
    const logRows = () => store.consentDatabase().prepare('SELECT tool, profile, deterministic_decision, outcome FROM s1_shadow_log').all();

    it('runs against the consent database and takes its settings from server.shadow', async () => {
      const shadow = await createShadow(store, configWith('  shadow:\n    enabled: true\n    sample_rate: 0.25\n    queue_max: 7\n'), metrics, {});
      expect(shadow.config).toMatchObject({ enabled: true, sample_rate: 0.25, queue_max: 7 });
      expect(shadow.db).toBe(store.consentDatabase());
    });

    it('records every observation as a metric and a log row, with the inference outcome and queue depth', async () => {
      const shadow = await createShadow(store, shadowOn, metrics, {});
      submit(shadow, 'deny');
      await vi.waitFor(async () => expect(await logRows()).toHaveLength(1));
      // No endpoint is configured, so the observation is logged as unavailable.
      expect(await logRows()).toEqual([{ tool: 'gh_cli', profile: 'ops', deterministic_decision: 'deny', outcome: 'unavailable' }]);
      expect(await samples(metrics.shadowTotal)).toEqual([{ outcome: 'unavailable', value: 1 }]);
      expect(await samples(metrics.shadowDepth)).toEqual([{ value: 0 }]);
      const latency = (await metrics.shadowLatency.get()).values.find(v => v.metricName?.endsWith('_count'));
      expect(latency?.value).toBe(1);
      // Without a prediction there is no agreement to report.
      expect(await samples(metrics.shadowAgreement)).toEqual([]);
    });

    it('asks the configured endpoint and reports agreement, and follows a reload that removes it', async () => {
      const fetch = vi.fn(async () => new Response(JSON.stringify({ label: 'escalate', confidence: 0.9 }), { status: 200 }));
      vi.stubGlobal('fetch', fetch);
      try {
        const withEndpoint = configWith('  shadow:\n    enabled: true\n    sample_rate: 1\n    endpoint: http://shadow.internal:9000/predict\n');
        const shadow = await createShadow(store, withEndpoint, metrics, {});
        submit(shadow, 'allow');
        await vi.waitFor(async () => expect(await logRows()).toHaveLength(1));
        expect(fetch).toHaveBeenCalledExactlyOnceWith('http://shadow.internal:9000/predict', expect.objectContaining({ method: 'POST', redirect: 'error' }));
        const sent = JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as Record<string, unknown>;
        expect(Object.keys(sent)).toEqual(['features']);
        expect(await samples(metrics.shadowAgreement)).toEqual([{ result: 's1_would_escalate', value: 1 }]);

        shadow.reconfigure(shadowOn.server.shadow);
        expect(shadow.config.endpoint).toBeUndefined();
        submit(shadow, 'allow');
        await vi.waitFor(async () => expect(await logRows()).toHaveLength(2));
        expect(fetch).toHaveBeenCalledTimes(1);
      } finally { vi.unstubAllGlobals(); }
    });

    it('does nothing for a disabled shadow section', async () => {
      const shadow = await createShadow(store, configWith(''), metrics, {});
      expect(shadow.config.enabled).toBe(false);
      submit(shadow);
      await new Promise(r => setTimeout(r, 30));
      expect(await logRows()).toEqual([]);
      expect(await samples(metrics.shadowTotal)).toEqual([]);
    });

    it('honours SPLICEDOCK_SHADOW=off, read live from the environment object on every submission', async () => {
      const env: Record<string, string | undefined> = { SPLICEDOCK_SHADOW: 'off' };
      const shadow = await createShadow(store, shadowOn, metrics, env as Env);
      submit(shadow);
      await new Promise(r => setTimeout(r, 30));
      expect(await logRows()).toEqual([]);

      env['SPLICEDOCK_SHADOW'] = undefined;
      submit(shadow);
      await vi.waitFor(async () => expect(await logRows()).toHaveLength(1));
    });

    it('only an exact "off" trips the kill switch', async () => {
      const shadow = await createShadow(store, shadowOn, metrics, { SPLICEDOCK_SHADOW: 'on' });
      submit(shadow);
      await vi.waitFor(async () => expect(await logRows()).toHaveLength(1));
    });

    it('drops nothing silently when the queue is full: the drop is counted', async () => {
      const shadow = await createShadow(store, configWith('  shadow:\n    enabled: true\n    sample_rate: 1\n    queue_max: 1\n'), metrics, {});
      submit(shadow);
      submit(shadow);
      submit(shadow);
      await vi.waitFor(async () => expect((await samples(metrics.shadowTotal)).length).toBeGreaterThan(0));
      const dropped = (await samples(metrics.shadowTotal)).find(s => s['outcome'] === 'dropped');
      expect(dropped).toMatchObject({ value: 2 });
    });

    it('registers a PSI collector that reads the shadow log of this store', async () => {
      await createShadow(store, shadowOn, metrics, {});
      expect(await samples(metrics.shadowPSI)).toEqual([]);

      const db = store.consentDatabase();
      const features = (argc_bucket: number) => JSON.stringify({ argc_bucket, subcommand_class: 'read', cwd_class: 'present' });
      const insert = db.prepare(
        'INSERT INTO s1_shadow_log(ts,tool,profile,features,deterministic_decision,s1_label,s1_confidence,s1_latency_ms,outcome) VALUES(?,?,?,?,?,?,?,?,?)',
      );
      const now = Date.now();
      await insert.run(now - 3 * 86_400_000, 't', 'ops', features(1), 'allow', null, null, 1, 'ok');
      await insert.run(now - 1000, 't', 'ops', features(3), 'allow', null, null, 1, 'ok');

      const psi = await samples(metrics.shadowPSI);
      expect(psi.map(s => s['feature']).sort()).toEqual(['argc_bucket', 'cwd_class', 'subcommand_class']);
      const argc = psi.find(s => s['feature'] === 'argc_bucket');
      const cwd = psi.find(s => s['feature'] === 'cwd_class');
      expect(Number(argc?.['value'])).toBeGreaterThan(0.1);
      expect(Number(cwd?.['value'])).toBeCloseTo(0, 10);
    });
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
