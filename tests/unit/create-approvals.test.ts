import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sendNotification = vi.hoisted(() => vi.fn(async (..._args: readonly unknown[]) => ({ statusCode: 201 })));
vi.mock('web-push', () => ({ sendNotification }));

import { createApprovals, type Approvals } from '../../src/create-approvals.js';
import { parseConfig } from '../../src/config-file.js';
import { setLogSink } from '../../src/common/logger.js';
import { runWithCaller, type CallerIdentity } from '../../src/common/request/context.js';
import { SplicedockStore } from '../../src/services/database/adapters/store.js';
import { createPrometheusMetrics, type PrometheusMetrics } from '../../src/services/metrics/adapters/prometheus/index.js';
import { readGrantConfig } from '../../src/services/policy/grants/config.js';
import type { Env } from '../../src/env-config.js';

const BASE_YAML = `
server:
  port: 8788
  admin_port: 8789
  admin_token_env: SPLICEDOCK_ADMIN_TOKEN
profiles: {}
tools: []
`;

const caller: CallerIdentity = { profile: 'ops', tokenId: 'tok-1', authenticated: true };

function config(consent = '') {
  return parseConfig(consent ? BASE_YAML.replace('server:\n', `server:\n  consent:\n${consent}\n`) : BASE_YAML, {});
}

/** Narrows a hook verdict to the pending-approval shape or fails the test. */
function pendingOf(verdict: { approved: boolean }): { id: string; expires_at: number } {
  if (verdict.approved || !('id' in verdict) || !('expires_at' in verdict)) throw new Error('expected a pending approval');
  const { id, expires_at } = verdict;
  if (typeof id !== 'string' || typeof expires_at !== 'number') throw new Error('expected a pending approval');
  return { id, expires_at };
}

async function counter(metric: { get(): Promise<{ values: { labels: Record<string, unknown>; value: number }[] }> }) {
  return (await metric.get()).values.map(v => ({ ...v.labels, value: v.value }));
}

describe('createApprovals', () => {
  let store: SplicedockStore;
  let metrics: PrometheusMetrics;
  let logs: { level: string; message: string }[];
  const made: Approvals[] = [];

  async function build(env: Env, cfg = config(), wiring?: Parameters<typeof createApprovals>[4]) {
    const approvals = createApprovals(store, cfg, metrics, env, wiring);
    made.push(approvals);
    return approvals;
  }

  beforeEach(async () => {
    store = await SplicedockStore.open(':memory:');
    metrics = createPrometheusMetrics();
    logs = [];
    sendNotification.mockClear();
    setLogSink(line => { logs.push(JSON.parse(line) as { level: string; message: string }); });
  });

  afterEach(async () => {
    for (const a of made.splice(0)) a.approvalService.stop();
    setLogSink(() => {});
    await store.close();
  });

  it('runs without push when no VAPID keys are configured', async () => {
    const approvals = await build({});
    expect(approvals.pushNotifier).toBeUndefined();
    expect(logs.map(l => l.message)).toContain('web push disabled (no VAPID keys)');
    await approvals.pushStore.upsert({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'a', auth: 'b' } });
    await runWithCaller(caller, () => approvals.approvalService.makeArgsHook('tool_x')('{}', 'm'));
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it.each([
    ['public key missing', { SPLICEDOCK_VAPID_PRIVATE_KEY: 'priv', SPLICEDOCK_VAPID_SUBJECT: 'https://ops.example' }],
    ['private key missing', { SPLICEDOCK_VAPID_PUBLIC_KEY: 'pub', SPLICEDOCK_VAPID_SUBJECT: 'https://ops.example' }],
    ['subject not https', { SPLICEDOCK_VAPID_PUBLIC_KEY: 'pub', SPLICEDOCK_VAPID_PRIVATE_KEY: 'priv', SPLICEDOCK_VAPID_SUBJECT: 'mailto:ops@example.com' }],
  ])('treats an incomplete VAPID setup as push disabled (%s)', async (_label, env) => {
    expect((await build(env)).pushNotifier).toBeUndefined();
  });

  it('notifies stored push subscribers when an approval is requested and VAPID is complete', async () => {
    const approvals = await build({
      SPLICEDOCK_VAPID_PUBLIC_KEY: 'pub', SPLICEDOCK_VAPID_PRIVATE_KEY: 'priv', SPLICEDOCK_VAPID_SUBJECT: 'https://ops.example',
    });
    expect(approvals.pushNotifier?.publicKey).toBe('pub');
    expect(logs.map(l => l.message)).toContain('web push enabled');
    const endpoint = 'https://fcm.googleapis.com/fcm/send/abc';
    await approvals.pushStore.upsert({ endpoint, keys: { p256dh: 'k', auth: 'a' } });
    const verdict = await runWithCaller(caller, () => approvals.approvalService.makeArgsHook('tool_x')('{}', 'm'));
    expect(verdict.approved).toBe(false);
    await vi.waitFor(() => expect(sendNotification).toHaveBeenCalledTimes(1));
    const [sub, payload, opts] = sendNotification.mock.calls[0] ?? [];
    expect(sub).toMatchObject({ endpoint });
    expect(JSON.parse(String(payload))).toMatchObject({ body: 'tool_x' });
    expect(opts).toMatchObject({ vapidDetails: { publicKey: 'pub', privateKey: 'priv', subject: 'https://ops.example' } });
  });

  it('counts approval lifecycle events and consent outcomes on the metrics it was given', async () => {
    const approvals = await build({});
    const verdict = await runWithCaller(caller, () => approvals.approvalService.makeArgsHook('tool_x')('{}', 'm'));
    const verdictP = pendingOf(verdict);
    expect(await counter(metrics.approvals)).toEqual([expect.objectContaining({ tool: 'tool_x', event: 'requested', value: 1 })]);
    expect(await approvals.approvalService.approve(verdictP.id, 'op')).toBe(true);
    expect(await counter(metrics.approvals)).toEqual(expect.arrayContaining([expect.objectContaining({ tool: 'tool_x', event: 'approved', value: 1 })]));
    // approve reports a latency, so the consent histogram is observed.
    expect(await counter(metrics.consent)).toEqual([expect.objectContaining({ level: 'weak', event: 'approved', value: 1 })]);
    const hist = (await metrics.consentLatency.get()).values.find(v => v.metricName === 'splicedock_consent_latency_seconds_count');
    expect(hist?.value).toBe(1);

    const second = await runWithCaller(caller, () => approvals.approvalService.makeArgsHook('tool_y')('{}', 'm'));
    const secondP = pendingOf(second);
    await approvals.approvalService.reject(secondP.id, 'op');
    // reject reports no latency: counted, but the histogram stays at one observation.
    expect(await counter(metrics.consent)).toEqual(expect.arrayContaining([expect.objectContaining({ level: 'weak', event: 'rejected', value: 1 })]));
    expect((await metrics.consentLatency.get()).values.find(v => v.metricName === 'splicedock_consent_latency_seconds_count')?.value).toBe(1);
  });

  describe('approval TTL', () => {
    async function ttlSeconds(approvals: Approvals): Promise<number> {
      const before = Date.now();
      const verdict = await runWithCaller(caller, () => approvals.approvalService.makeArgsHook('tool_x')('{}', 'm'));
      const verdictP = pendingOf(verdict);
      return Math.round((verdictP.expires_at - before) / 1000);
    }

    it('defaults to the configured consent.approval_ttl_seconds', async () => {
      expect(await ttlSeconds(await build({}, config('    approval_ttl_seconds: 90')))).toBe(90);
    });

    it('lets APPROVAL_TTL_SEC override the config', async () => {
      expect(await ttlSeconds(await build({ APPROVAL_TTL_SEC: '45' }, config('    approval_ttl_seconds: 90')))).toBe(45);
    });

    it.each(['0', '-5', 'abc', ''])('ignores an unusable APPROVAL_TTL_SEC (%j) and keeps the config', async (raw) => {
      expect(await ttlSeconds(await build({ APPROVAL_TTL_SEC: raw }, config('    approval_ttl_seconds: 90')))).toBe(90);
    });
  });

  it('uses consent.link_ttl_seconds for strong-consent links', async () => {
    const approvals = await build({}, config('    link_ttl_seconds: 30'));
    const before = Date.now();
    const verdict = await runWithCaller(caller, () => approvals.approvalService.makeArgsHook('tool_x', undefined, true)('{}', 'm'));
    const verdictP = pendingOf(verdict);
    const link = await approvals.approvalService.issueConsentLink(verdictP.id);
    expect(link).not.toBeNull();
    expect(Math.round(((link?.expires_at ?? 0) - before) / 1000)).toBe(30);
  });

  it('only reserves a webauthn-approved strong request when consent is enabled', async () => {
    async function run(consent: string): Promise<boolean> {
      const approvals = await build({}, config(consent));
      const hook = approvals.approvalService.makeArgsHook('tool_s', undefined, true);
      const pending = await runWithCaller(caller, () => hook('{}', 'm'));
      const pendingP = pendingOf(pending);
      await store.consentDatabase()
        .prepare("UPDATE pending_approvals SET status='approved', approved_at=?, consent_method='webauthn' WHERE id=?")
        .run(Date.now(), pendingP.id);
      return (await runWithCaller(caller, () => hook('{}', 'm'))).approved;
    }
    expect(await run('    enabled: true')).toBe(true);
    await store.consentDatabase().prepare('DELETE FROM pending_approvals').run();
    expect(await run('    enabled: false')).toBe(false);
  });

  describe('standing grants', () => {
    it('warns that grants are effectively off when enabled without namespaces', async () => {
      await build({ SPLICEDOCK_GRANTS: '1' });
      expect(logs.filter(l => l.level === 'warn').map(l => l.message)).toContain(
        'SPLICEDOCK_GRANTS=1 but SPLICEDOCK_GRANT_NAMESPACES is empty: standing grants are effectively off (ADR 0010)',
      );
    });

    it('stays quiet when grants are on with a namespace, or off entirely', async () => {
      await build({ SPLICEDOCK_GRANTS: '1', SPLICEDOCK_GRANT_NAMESPACES: 'prod' });
      await build({});
      expect(logs.filter(l => l.level === 'warn')).toEqual([]);
    });

    it('enables the grant store only for SPLICEDOCK_GRANTS=1 and drops invalid namespaces with a warning', async () => {
      const on = await build({ SPLICEDOCK_GRANTS: '1', SPLICEDOCK_GRANT_NAMESPACES: 'prod,Bad_NS' });
      const off = await build({ SPLICEDOCK_GRANTS: 'true' });
      expect(on.approvalService.grants.enabled).toBe(true);
      expect(off.approvalService.grants.enabled).toBe(false);
      expect(logs.filter(l => l.level === 'warn').map(l => l.message)).toContain('SPLICEDOCK_GRANT_NAMESPACES: ignoring invalid namespace name');
    });

    it('warns that SPLICEDOCK_GRANT_CONTEXT_MIN_SIM is ignored', async () => {
      await build({ SPLICEDOCK_GRANT_CONTEXT_MIN_SIM: '0.5' });
      expect(logs.map(l => l.message)).toContain('SPLICEDOCK_GRANT_CONTEXT_MIN_SIM is ignored: standing grants match on operation shape only (ADR 0009)');
    });

    it('refuses to start with an invalid grant threshold or exceptions list', () => {
      expect(() => createApprovals(store, config(), metrics, { SPLICEDOCK_GRANTS: '1', SPLICEDOCK_GRANT_THRESHOLD: '0' }))
        .toThrow('SPLICEDOCK_GRANT_THRESHOLD must be a whole number above 0');
      for (const list of ['[{"tool":""}]', '{}', 'kubectl drain']) {
        expect(() => createApprovals(store, config(), metrics, { SPLICEDOCK_GRANTS: '1', SPLICEDOCK_GRANT_EXCEPTIONS: list }))
          .toThrow('SPLICEDOCK_GRANT_EXCEPTIONS must be a JSON array such as [{"tool":"kubectl","verb_path":"drain"}]');
      }
    });

    it('takes an empty threshold or exceptions list for a missing one', () => {
      const env = { SPLICEDOCK_GRANTS: '1', SPLICEDOCK_GRANT_THRESHOLD: '', SPLICEDOCK_GRANT_EXCEPTIONS: '' };
      expect(readGrantConfig(env)).toEqual({ threshold: 3, exceptions: undefined });
      expect(readGrantConfig({ ...env, SPLICEDOCK_GRANT_EXCEPTIONS: '[]' })).toEqual({ threshold: 3, exceptions: [] });
    });
  });

  describe('decision wiring', () => {
    async function decide(approvals: Approvals, how: 'approve' | 'reject'): Promise<void> {
      const verdict = await runWithCaller(caller, () => approvals.approvalService.makeArgsHook('tool_x')('{}', 'm'));
      const verdictP = pendingOf(verdict);
      expect(await approvals.approvalService[how](verdictP.id, 'op')).toBe(true);
    }

    it('passes decisions to the supplied onDecision hook', async () => {
      const onDecision = vi.fn();
      const approvals = await build({}, config(), { onDecision });
      await decide(approvals, 'approve');
      expect(onDecision).toHaveBeenCalledWith(expect.objectContaining({ tool: 'tool_x', decision: 'approved', by: 'op' }));
    });

    it('decides normally with no onDecision hook, and a throwing hook never undoes the decision', async () => {
      await decide(await build({}), 'reject');
      const throwing = await build({}, config(), { onDecision: () => { throw new Error('hook down'); } });
      await decide(throwing, 'approve');
      expect(logs.some(l => l.message === 'approval onDecision hook failed')).toBe(true);
    });
  });
});
