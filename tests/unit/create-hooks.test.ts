import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAdmissionSlot,
  createArgsGuardSlot,
  createCodeModeGateSlot,
  createJudgeTraceReviewer,
  createRuntimeCodeModeHooks,
  createToolArgsGuard,
  createToolCallObserver,
  createToolCallObserverSlot,
  createToolHooks,
  createTraceReviewSlot,
  type ToolHooksDeps,
} from '../../src/create-hooks.js';
import type { CodeModeJudgeState } from '../../src/code-mode-judge-resolver.js';
import { createApprovals, type Approvals } from '../../src/create-approvals.js';
import { createBreaker } from '../../src/create-observers.js';
import { parseConfig } from '../../src/config-file.js';
import { builtinCliProfiles } from '../../src/builtin-backends.js';
import { setLogSink } from '../../src/common/logger.js';
import { runWithCaller, type CallerIdentity } from '../../src/common/request/context.js';
import type { ToolAccessPolicy } from '../../src/config/types.js';
import type { JudgeConfig } from '../../src/services/code-mode/judge.js';
import type { TraceEntry } from '../../src/services/code-mode/preflight.js';
import type { AdmissionInput, AdmissionService } from '../../src/services/mcp-guard/admission.js';
import { AuditBuffer } from '../../src/services/audit/base.js';
import { ToolMetrics } from '../../src/services/metrics/base.js';
import { createPrometheusMetrics, type PrometheusMetrics } from '../../src/services/metrics/adapters/prometheus/index.js';
import { SplicedockStore } from '../../src/services/database/adapters/store.js';
import { PolicyStore } from '../../src/services/policy/base.js';
import type { CircuitBreaker } from '../../src/services/policy/breaker/index.js';

const YAML = `
server:
  port: 8788
  admin_port: 8789
  admin_token_env: SPLICEDOCK_ADMIN_TOKEN
profiles: {}
tools: []
`;

const caller: CallerIdentity = { profile: 'ops', tokenId: 'tok-1', authenticated: true };
const anonymous: CallerIdentity = { profile: 'ops', tokenId: 'tok-2', authenticated: false };

const judgeConfig: JudgeConfig = {
  mode: 'enforce',
  baseUrl: 'https://llm.example.com/v1',
  model: 'judge-model',
  apiKey: undefined,
  timeoutMs: 1000,
  maxScriptChars: 2000,
  profiles: undefined,
};
const observeConfig: JudgeConfig = { ...judgeConfig, mode: 'observe' };

const READ_SCRIPT = "await tools.call('argocd__list_applications', {});";
const WRITE_SCRIPT = "await tools.call('argocd__delete_application', { name: 'a' });";

const policyDecision = { tool: 'x', profile: 'ops', decision: 'allow' as const, rule: 'none' };

async function samples(metric: { get(): Promise<{ values: { labels: Record<string, unknown>; value: number }[] }> }): Promise<Record<string, unknown>[]> {
  return (await metric.get()).values.map(v => ({ ...v.labels, value: v.value }));
}

/** The model endpoint answers with this verdict; nothing leaves the process. */
function stubJudge(verdict: 'allow' | 'escalate') {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string | URL | Request) => {
    calls.push(String(url));
    return Response.json({ choices: [{ message: { content: JSON.stringify({ verdict, reason: 'stubbed' }) } }] });
  });
  return calls;
}

describe('create-hooks', () => {
  let store: SplicedockStore;
  let metrics: PrometheusMetrics;
  let auditBuffer: AuditBuffer;
  let toolMetrics: ToolMetrics;
  let approvals: Approvals;
  let breaker: CircuitBreaker;
  let policyStore: PolicyStore;
  let filePolicies: Record<string, ToolAccessPolicy | undefined>;
  let deps: ToolHooksDeps;

  beforeEach(async () => {
    setLogSink(() => {});
    store = await SplicedockStore.open(':memory:');
    metrics = createPrometheusMetrics();
    const config = parseConfig(YAML, {});
    auditBuffer = new AuditBuffer(50);
    toolMetrics = new ToolMetrics();
    approvals = createApprovals(store, config, metrics, {});
    breaker = await createBreaker(store, config, metrics);
    filePolicies = {};
    policyStore = new PolicyStore(store, (tool, profile) => filePolicies[profile ? `${profile}:${tool}` : tool] ?? filePolicies[tool]);
    deps = { originOf: () => undefined, policyStore, auditBuffer, toolMetrics, metrics, breaker, approvalService: approvals.approvalService };
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    approvals.approvalService.stop();
    await store.close();
  });

  describe('slots fail closed until bound', () => {
    it('args guard slot blocks, then delegates, then follows a rebind', async () => {
      const slot = createArgsGuardSlot();
      const call = { tool: 't', configName: 't', args: {} };
      expect(await slot.guard(call)).toEqual({ kind: 'blocked', message: 'args policy is not ready yet; retry shortly' });
      const seen: string[] = [];
      slot.bind(async c => { seen.push(`first:${c.tool}`); return { kind: 'blocked', message: 'first' }; });
      expect(await slot.guard(call)).toEqual({ kind: 'blocked', message: 'first' });
      slot.bind(async c => { seen.push(`second:${c.tool}`); return { kind: 'blocked', message: 'second' }; });
      expect(await slot.guard(call)).toEqual({ kind: 'blocked', message: 'second' });
      expect(seen).toEqual(['first:t', 'second:t']);
    });

    it('code mode gate slot has no gate when the judge is off, and binding is a no-op', () => {
      const slot = createCodeModeGateSlot(undefined);
      expect(slot.gate).toBeUndefined();
      expect(() => slot.bind(async () => ({ kind: 'blocked', message: 'ignored' }))).not.toThrow();
      expect(slot.gate).toBeUndefined();
    });

    it.each([['a judge config', judgeConfig], ['the bare true flag', true as const]])('code mode gate slot refuses until bound when given %s', async (_label, config) => {
      const slot = createCodeModeGateSlot(config);
      if (!slot.gate) throw new Error('expected a gate');
      expect(await slot.gate('x')).toEqual({ kind: 'blocked', message: 'Code Mode judge is not ready yet; retry shortly' });
      slot.bind(async code => ({ kind: 'blocked', message: `bound:${code}` }));
      expect(await slot.gate('x')).toEqual({ kind: 'blocked', message: 'bound:x' });
    });

    it('trace review slot is absent with the judge off and refuses until bound when on', async () => {
      expect(createTraceReviewSlot(undefined).review).toBeUndefined();
      const slot = createTraceReviewSlot(judgeConfig);
      if (!slot.review) throw new Error('expected a reviewer');
      const input = { code: 'c', profile: 'ops', requests: [] };
      expect(await slot.review(input, AbortSignal.timeout(1000))).toBe(false);
      let sawProfile = '';
      slot.bind(async ({ profile }) => { sawProfile = profile; return true; });
      expect(await slot.review(input, AbortSignal.timeout(1000))).toBe(true);
      expect(sawProfile).toBe('ops');
    });
  });

  describe('createRuntimeCodeModeHooks', () => {
    const hooks = (state: CodeModeJudgeState) => createRuntimeCodeModeHooks(async () => state, deps);

    it('proceeds without judging while the judge is off', async () => {
      const calls = stubJudge('escalate');
      const outcome = await hooks({ kind: 'off' }).gate(WRITE_SCRIPT);
      expect(outcome.kind).toBe('proceed');
      if (outcome.kind === 'proceed') {
        await expect(outcome.settle.dispatched()).resolves.toBeUndefined();
        await expect(outcome.settle.preSendFailure()).resolves.toBeUndefined();
        await expect(outcome.settle.result(true)).resolves.toBeUndefined();
      }
      expect(calls).toEqual([]);
    });

    it('blocks every script when the judge configuration is unavailable', async () => {
      expect(await hooks({ kind: 'blocked' }).gate(READ_SCRIPT)).toEqual({
        kind: 'blocked',
        message: 'Code Mode judge configuration is unavailable',
      });
    });

    it('re-resolves the state on each call so a runtime switch takes effect', async () => {
      let state: CodeModeJudgeState = { kind: 'off' };
      const { gate } = createRuntimeCodeModeHooks(async () => state, deps);
      expect((await gate(READ_SCRIPT)).kind).toBe('proceed');
      state = { kind: 'blocked' };
      expect((await gate(READ_SCRIPT)).kind).toBe('blocked');
    });

    it('lets a read-only script through when the active judge allows it, and counts the decision', async () => {
      const calls = stubJudge('allow');
      const outcome = await runWithCaller(caller, () => hooks({ kind: 'active', config: judgeConfig }).gate(READ_SCRIPT));
      expect(outcome.kind).toBe('proceed');
      expect(calls).toEqual(['https://llm.example.com/v1/chat/completions']);
      expect(await samples(metrics.policyDecisions)).toEqual([
        { tool: 'code_mode__execute', profile: 'ops', decision: 'allow', rule: 'llm_judge', value: 1 },
      ]);
    });

    it('knows the server of a tool, so that its name does not count as the operation', async () => {
      const calls = stubJudge('allow');
      deps = { ...deps, originOf: tool => (tool.startsWith('my__search__') ? 'my__search' : undefined) };
      const script = (tool: string) => `await tools.call('${tool}', {});`;
      const trace = (name: string): TraceEntry =>
        ({ tool: `my__search__${name}`, driver: 'mcp_proxy', url: 'http://up', method: 'tools/call', params: { name, arguments: {} } });
      await runWithCaller(caller, async () => {
        const { gate, review } = hooks({ kind: 'active', config: judgeConfig });
        const reviewed = (name: string) => review({ code: 'c', profile: 'ops', requests: [trace(name)] }, AbortSignal.timeout(1000));
        expect((await gate(script('my__search__add_note'))).kind).toBe('blocked');
        expect(await reviewed('add_note')).toBe(false);
        expect(calls).toEqual([]);
        expect((await gate(script('my__search__list_notes'))).kind).toBe('proceed');
        expect(await reviewed('list_notes')).toBe(true);
        expect(calls).toHaveLength(2);
      });
    });

    it('sends a script the judge escalates to a human approval', async () => {
      stubJudge('escalate');
      const outcome = await runWithCaller(caller, () => hooks({ kind: 'active', config: judgeConfig }).gate(READ_SCRIPT));
      expect(outcome.kind).toBe('blocked');
      if (outcome.kind === 'blocked') expect(outcome.message).toMatch(/^Approval required: .*judge_reason.*approval id: [0-9a-f-]{36}\)\.$/);
      expect(await samples(metrics.policyDecisions)).toEqual([
        { tool: 'code_mode__execute', profile: 'ops', decision: 'approval_required', rule: 'llm_judge', value: 1 },
      ]);
    });

    it('escalates a statically unclean script without asking the model, and audits that it is held', async () => {
      const calls = stubJudge('allow');
      const outcome = await runWithCaller(caller, () => hooks({ kind: 'active', config: judgeConfig }).gate(WRITE_SCRIPT));
      expect(outcome.kind).toBe('blocked');
      expect(calls).toEqual([]);
      expect(auditBuffer.recent(5)).toMatchObject([
        { tool: 'code_mode__execute', decision: 'approval', rule: 'static_check', argv_len: 1 },
      ]);
      expect(typeof auditBuffer.recent(1)[0]?.ts).toBe('number');
    });

    it('refuses a script from a caller without a profile token', async () => {
      stubJudge('escalate');
      const outcome = await runWithCaller(anonymous, () => hooks({ kind: 'active', config: judgeConfig }).gate(READ_SCRIPT));
      expect(outcome).toEqual({
        kind: 'blocked',
        message: 'Code Mode script needs human review, but no approval can be requested without a profile token',
      });
    });

    it('labels decisions with profile "unknown" when no caller is in scope', async () => {
      stubJudge('allow');
      await hooks({ kind: 'active', config: judgeConfig }).gate(READ_SCRIPT);
      expect(await samples(metrics.policyDecisions)).toEqual([
        { tool: 'code_mode__execute', profile: 'unknown', decision: 'allow', rule: 'llm_judge', value: 1 },
      ]);
    });

    describe('review', () => {
      const writeTrace: TraceEntry[] = [{ tool: 'gh__run', driver: 'cli', command: 'gh', argv: ['pr', 'merge'], cwd: '/tmp' }];
      const readTrace: TraceEntry[] = [{ tool: 'argocd__list_applications', url: 'https://argocd.example.com/api/v1/applications', method: 'GET' }];
      const input = (requests: TraceEntry[]) => ({ code: READ_SCRIPT, profile: 'ops', requests });

      it('is unavailable and rejects traces while the judge is off or blocked', async () => {
        for (const state of [{ kind: 'off' }, { kind: 'blocked' }] as const) {
          const { review } = hooks(state);
          expect(await review.available?.()).toBe(false);
          expect(await review(input(readTrace), AbortSignal.timeout(1000))).toBe(false);
        }
        expect(await samples(metrics.policyDecisions)).toEqual([]);
      });

      it('is available and delegates to the judge when active', async () => {
        const calls = stubJudge('allow');
        const { review } = hooks({ kind: 'active', config: judgeConfig });
        expect(await review.available?.()).toBe(true);
        expect(await review(input(readTrace), AbortSignal.timeout(1000))).toBe(true);
        expect(calls).toHaveLength(1);
        expect(await samples(metrics.policyDecisions)).toEqual([
          { tool: 'code_mode__execute', profile: 'ops', decision: 'allow', rule: 'trace_judge', value: 1 },
        ]);
      });

      it('refuses a trace containing a CLI operation without calling the model', async () => {
        const calls = stubJudge('allow');
        const { review } = hooks({ kind: 'active', config: judgeConfig });
        expect(await review(input(writeTrace), AbortSignal.timeout(1000))).toBe(false);
        expect(calls).toEqual([]);
        expect(await samples(metrics.policyDecisions)).toEqual([
          { tool: 'code_mode__execute', profile: 'ops', decision: 'deny', rule: 'trace_check', value: 1 },
        ]);
      });
    });
  });

  describe('createJudgeTraceReviewer', () => {
    it('in observe mode records the disagreement and lets the replay continue', async () => {
      stubJudge('allow');
      const review = createJudgeTraceReviewer(observeConfig, deps);
      const trace: TraceEntry[] = [{ tool: 'gh__run', driver: 'cli', command: 'gh', argv: ['pr', 'merge'], cwd: '/tmp' }];
      expect(await review({ code: 'c', profile: 'ops', requests: trace }, AbortSignal.timeout(1000))).toBe(true);
      const rules = (await samples(metrics.policyDecisions)).map(s => s.rule).sort();
      expect(rules).toEqual(['trace_check_observed', 'trace_judge_observed', 'trace_static_disagree']);
    });
  });

  describe('createToolArgsGuard', () => {
    const denyBig: ToolAccessPolicy = {
      args: { rules: [{ name: 'huge', when: { path: 'amount', gt: 100 }, action: 'deny' }] },
    };
    const approveBig: ToolAccessPolicy = {
      args: { rules: [{ name: 'big', when: { path: 'amount', gt: 100 }, action: 'approval' }] },
    };
    const call = (amount: number) => ({ tool: 'bank__pay', configName: 'bank', args: { amount } });

    it('proceeds when the tool has no args policy, recording nothing', async () => {
      const outcome = await createToolArgsGuard(deps)(call(5000));
      expect(outcome.kind).toBe('proceed');
      expect(auditBuffer.recent(5)).toEqual([]);
      expect(toolMetrics.list()).toEqual([]);
    });

    it('proceeds when the args policy has no matching rule', async () => {
      filePolicies.bank = denyBig;
      expect((await createToolArgsGuard(deps)(call(5))).kind).toBe('proceed');
      expect(auditBuffer.recent(5)).toEqual([]);
    });

    it('denies a matching rule and feeds the audit buffer, tool metrics and decision counter', async () => {
      filePolicies.bank = denyBig;
      const outcome = await runWithCaller(caller, () => createToolArgsGuard(deps)(call(500)));
      expect(outcome).toEqual({ kind: 'blocked', message: 'Denied by policy.args_policy.huge' });
      expect(auditBuffer.recent(5)).toMatchObject([{ tool: 'bank', decision: 'deny', rule: 'args_policy.huge', argv_len: 1 }]);
      expect(typeof auditBuffer.recent(1)[0]?.ts).toBe('number');
      expect(toolMetrics.get('bank')).toMatchObject({ total: 1, deny: 1, rule_denies: { 'args_policy.huge': 1 } });
      expect(await samples(metrics.policyDecisions)).toEqual([
        { tool: 'bank__pay', profile: 'ops', decision: 'deny', rule: 'args_policy.huge', value: 1 },
      ]);
    });

    it('resolves the policy for the caller profile, preferring a profile override', async () => {
      filePolicies.bank = denyBig;
      await store.setProfilePolicyOverride('bank', 'ops', { args: { rules: [{ name: 'tiny', when: { path: 'amount', gt: 1 }, action: 'deny' }] } }, null);
      const guard = createToolArgsGuard(deps);
      expect(await runWithCaller(caller, () => guard(call(5)))).toEqual({ kind: 'blocked', message: 'Denied by policy.args_policy.tiny' });
      const other: CallerIdentity = { profile: 'dev', tokenId: 'tok-9', authenticated: true };
      expect((await runWithCaller(other, () => guard(call(5)))).kind).toBe('proceed');
    });

    it('raises a pending approval for an authenticated caller and counts approval_required', async () => {
      filePolicies.bank = approveBig;
      const outcome = await runWithCaller(caller, () => createToolArgsGuard(deps)(call(500)));
      expect(outcome.kind).toBe('blocked');
      if (outcome.kind === 'blocked') expect(outcome.message).toMatch(/^Approval required: .*approval id: [0-9a-f-]{36}\)\.$/);
      expect(await samples(metrics.policyDecisions)).toEqual([
        { tool: 'bank__pay', profile: 'ops', decision: 'approval_required', rule: 'args_policy.big', value: 1 },
      ]);
      const pending = await store.consentDatabase().prepare("SELECT tool, status, profile FROM pending_approvals").all();
      expect(pending).toEqual([{ tool: 'bank__pay', status: 'pending', profile: 'ops' }]);
    });

    it('turns the approval into a denial for a caller with no profile token, creating nothing', async () => {
      filePolicies.bank = approveBig;
      const outcome = await runWithCaller(anonymous, () => createToolArgsGuard(deps)(call(500)));
      expect(outcome).toEqual({ kind: 'blocked', message: 'Denied by policy.args_policy.big' });
      expect(await store.consentDatabase().prepare('SELECT id FROM pending_approvals').all()).toEqual([]);
    });

    it('uses profile "unknown" when no caller is in scope', async () => {
      filePolicies.bank = denyBig;
      await createToolArgsGuard(deps)(call(500));
      expect(await samples(metrics.policyDecisions)).toMatchObject([{ profile: 'unknown', decision: 'deny' }]);
    });

    it('counts a security denial against the breaker for an authenticated caller', async () => {
      filePolicies.bank = denyBig;
      await runWithCaller(caller, () => createToolArgsGuard(deps)(call(500)));
      const rows = await breaker.list();
      expect(rows.map(r => ({ scope: r.scope, denials: r.denials }))).toEqual([{ scope: 'global', denials: 1 }]);
    });
  });

  describe('tool call observer', () => {
    it('slot drops records until bound, then forwards and follows a rebind', () => {
      const slot = createToolCallObserverSlot();
      const record = { tool: 'http__x', decision: 'allow' as const, argv_len: 0 };
      expect(() => slot.observe(record)).not.toThrow();
      const seen: string[] = [];
      slot.bind(r => { seen.push(`a:${r.tool}`); });
      slot.observe(record);
      slot.bind(r => { seen.push(`b:${r.tool}`); });
      slot.observe(record);
      expect(seen).toEqual(['a:http__x', 'b:http__x']);
    });

    it('omits the optional fields when the record does not carry them', () => {
      createToolCallObserver(deps)({ tool: 'http__x', decision: 'allow', argv_len: 2 });
      const [entry] = auditBuffer.recent(1);
      expect(entry).toBeDefined();
      expect(Object.keys(entry ?? {}).sort()).toEqual(['argv_len', 'decision', 'tool', 'ts']);
      expect(toolMetrics.get('http__x')).toMatchObject({ total: 1, allow: 1, deny: 0, last_duration_ms: null });
    });

    it('carries rule, request id and duration into the audit entry and metrics', () => {
      createToolCallObserver(deps)({
        tool: 'cli__y', decision: 'deny', rule: 'deny_subcommands', argv_len: 3, duration_ms: 42, request_id: 'req-1',
      });
      expect(auditBuffer.recent(1)).toMatchObject([
        { tool: 'cli__y', decision: 'deny', rule: 'deny_subcommands', argv_len: 3, request_id: 'req-1' },
      ]);
      expect(toolMetrics.get('cli__y')).toMatchObject({ total: 1, deny: 1, last_duration_ms: 42, rule_denies: { deny_subcommands: 1 } });
    });

    it('needs only the audit buffer and tool metrics', () => {
      createToolCallObserver({ auditBuffer, toolMetrics })({ tool: 'z', decision: 'allow', argv_len: 0 });
      expect(auditBuffer.recent(5)).toHaveLength(1);
    });
  });

  describe('createToolHooks', () => {
    const cliTool = (() => {
      const cfg = parseConfig(`${YAML.replace('tools: []', '')}
tools:
  - type: cli_passthrough
    name: gh_cli
    description: gh passthrough
    command: gh
    env: []
    timeout_ms: 5000
`, {});
      const tool = cfg.tools.find(t => t.type === 'cli_passthrough');
      if (!tool || tool.type !== 'cli_passthrough') throw new Error('fixture tool missing');
      return tool;
    })();

    it('exposes the shared breaker, settler and builtin CLI profiles', () => {
      const hooks = createToolHooks(deps);
      expect(hooks.circuitBreaker).toBe(breaker);
      expect(hooks.approvalSettler).toBe(approvals.approvalService);
      expect(hooks.cliProfiles).toBe(builtinCliProfiles);
    });

    it('resolves the effective policy by config name and caller profile', async () => {
      const hooks = createToolHooks(deps);
      const fileOnly: ToolAccessPolicy = { require_strong: true };
      const scoped: ToolAccessPolicy = { require_strong: false };
      filePolicies.gh_cli = fileOnly;
      filePolicies['ops:gh_cli'] = scoped;
      expect(await hooks.effectivePolicyResolver?.(cliTool)).toEqual(fileOnly);
      expect(await hooks.effectivePolicyResolver?.(cliTool, 'ops')).toEqual(scoped);
      await store.setPolicyOverride('gh_cli', { require_strong: true, args: { rules: [{ when: { path: 'a', exists: true }, action: 'deny' }] } });
      expect((await hooks.effectivePolicyResolver?.(cliTool, 'dev'))?.args?.rules).toHaveLength(1);
    });

    it('audit and metrics sinks write to the buffer and tool metrics, stamping the audit time', () => {
      const hooks = createToolHooks(deps);
      const before = Date.now();
      hooks.auditSink?.({ tool: 'gh_cli', decision: 'deny', rule: 'deny_subcommands', argv_len: 4 });
      hooks.metricsSink?.({ tool: 'gh_cli', decision: 'deny', rule: 'deny_subcommands', duration_ms: 7 });
      const [entry] = auditBuffer.recent(1);
      expect(entry).toMatchObject({ tool: 'gh_cli', decision: 'deny', rule: 'deny_subcommands', argv_len: 4 });
      expect(entry?.ts).toBeGreaterThanOrEqual(before);
      expect(toolMetrics.get('gh_cli')).toMatchObject({ total: 1, deny: 1, last_duration_ms: 7 });
    });

    it('policy decision sink increments the decision counter', async () => {
      const hooks = createToolHooks(deps);
      hooks.policyDecisionSink?.(policyDecision);
      hooks.policyDecisionSink?.(policyDecision);
      expect(await samples(metrics.policyDecisions)).toEqual([{ tool: 'x', profile: 'ops', decision: 'allow', rule: 'none', value: 2 }]);
    });

    it('approval hook factory binds the hook to the cwd and leaves caller resolution to the request', async () => {
      const hooks = createToolHooks(deps);
      const hook = hooks.approvalHookFactory?.('gh_cli', { cwd: '/work', requireStrong: false });
      if (!hook) throw new Error('expected a hook');
      const verdict = await runWithCaller(caller, () => hook({ tool: 'gh_cli', argv: ['pr', 'merge'], rule: 'approval_subcommands', matched: 'merge' }));
      expect(verdict).toMatchObject({ approved: false });
      expect(await runWithCaller(anonymous, () => hook({ tool: 'gh_cli', argv: ['pr', 'merge'], rule: 'approval_subcommands', matched: 'merge' }))).toEqual({
        approved: false,
        refused: 'approval_requires_profile_token',
      });
      const rows = await store.consentDatabase().prepare('SELECT tool, cwd FROM pending_approvals').all();
      expect(rows).toEqual([{ tool: 'gh_cli', cwd: '/work' }]);
    });
  });

  describe('createAdmissionSlot', () => {
    const input: AdmissionInput = {
      subjectKey: 'srv-1',
      manifest: { tools: [], prompts: [] },
      sections: { identity: null, capabilities: null, execution: null, policy: null },
      facts: {},
    };

    it('admits everything while the guard is off and nothing is bound', async () => {
      expect(await createAdmissionSlot(false).service.admit(input)).toEqual({ admitted: true });
    });

    it('refuses while the guard is on and nothing is bound', async () => {
      expect(await createAdmissionSlot(true).service.admit(input)).toEqual({ admitted: false });
    });

    it('delegates to the bound service whichever way the guard flag is set', async () => {
      for (const enabled of [true, false]) {
        const slot = createAdmissionSlot(enabled);
        const seen: string[] = [];
        const bound: AdmissionService = { admit: async i => { seen.push(i.subjectKey); return { admitted: !enabled }; } };
        slot.bind(bound);
        expect(await slot.service.admit(input)).toEqual({ admitted: !enabled });
        expect(seen).toEqual(['srv-1']);
      }
    });
  });
});
