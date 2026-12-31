import type { CodeModeJudgeState } from './code-mode-judge-resolver.js';
import type { AdmissionService } from './services/mcp-guard/admission.js';
import type { ToolCallObserver, ToolHooks } from './services/tools/hooks.js';
import type { CircuitBreaker } from './services/policy/breaker/index.js';
import type { ApprovalService } from './services/approvals/base.js';
import type { AuditBuffer } from './services/audit/base.js';
import type { ToolMetrics } from './services/metrics/base.js';
import type { PolicyStore } from './services/policy/base.js';
import type { PrometheusMetrics } from './services/metrics/adapters/prometheus/index.js';
import { builtinCliProfiles } from './builtin-backends.js';
import { currentCaller } from './common/request/context.js';
import { createArgsGuard, type ArgsGuard, type ArgsGuardOutcome } from './services/policy/args/guard.js';
import { createScriptJudge, type JudgeConfig } from './services/code-mode/judge.js';
import { createCodeModeGate } from './services/code-mode/judge-gate.js';
import type { OriginLookup } from './services/code-mode/static-check.js';
import { createTraceJudge, createTraceReviewer, type TraceReview } from './services/code-mode/trace-review.js';

/** The MCP server is built before the approval service exists, so it gets a
 *  slot. Until `bind` runs, every guarded call is refused (fail closed). */
export function createArgsGuardSlot(): { readonly guard: ArgsGuard; bind(next: ArgsGuard): void } {
  let current: ArgsGuard | undefined;
  return {
    guard: async call => current
      ? await current(call)
      : { kind: 'blocked', message: 'args policy is not ready yet; retry shortly' },
    bind: next => { current = next; },
  };
}

export type CodeModeGate = (code: string) => Promise<ArgsGuardOutcome>;

/** Same idea as the args guard slot, for the Code Mode judge. With the judge
 *  off there is no gate at all; with it on, scripts are refused until `bind`. */
export function createCodeModeGateSlot(config: JudgeConfig | true | undefined): { readonly gate: CodeModeGate | undefined; bind(next: CodeModeGate): void } {
  if (!config) return { gate: undefined, bind: () => undefined };
  let current: CodeModeGate | undefined;
  return {
    gate: async code => current
      ? await current(code)
      : { kind: 'blocked', message: 'Code Mode judge is not ready yet; retry shortly' },
    bind: next => { current = next; },
  };
}

/** The LLM-as-judge gate for `code_mode__execute`, on the same sinks and approval flow as the args guard. */
export function createJudgeGate(config: JudgeConfig, deps: ToolHooksDeps): CodeModeGate {
  const { approvalService, auditBuffer, metrics, originOf } = deps;
  return createCodeModeGate({
    config,
    originOf,
    judge: createScriptJudge(config),
    profile: () => currentCaller()?.profile ?? 'unknown',
    approve: (tool, requireStrong) => approvalService.makeArgsHook(tool, undefined, requireStrong),
    settler: approvalService,
    audit: entry => auditBuffer.push({ ...entry, ts: Date.now() }),
    decision: e => metrics.policyDecisions.inc(e as unknown as Record<string, string>),
  });
}

/** Slot for the in-process preflight trace reviewer. With the judge off there
 *  is none (the `_REVIEW_URL` sidecar applies); with it on, traces are refused until `bind`. */
export function createTraceReviewSlot(config: JudgeConfig | true | undefined): { readonly review: TraceReview | undefined; bind(next: TraceReview): void } {
  if (!config) return { review: undefined, bind: () => undefined };
  let current: TraceReview | undefined;
  return {
    review: async (input, signal) => (current ? await current(input, signal) : false),
    bind: next => { current = next; },
  };
}

/** Reviews preflight traces with the judge model, on the same decision metric as the script gate. */
export function createJudgeTraceReviewer(config: JudgeConfig, deps: ToolHooksDeps): TraceReview {
  return createTraceReviewer({
    config,
    originOf: deps.originOf,
    judge: createTraceJudge(config),
    decision: e => deps.metrics.policyDecisions.inc(e as unknown as Record<string, string>),
  });
}

const offSettle = {
  dispatched: async () => undefined,
  preSendFailure: async () => undefined,
  result: async () => undefined,
};

export function createRuntimeCodeModeHooks(resolve: () => Promise<CodeModeJudgeState>, deps: ToolHooksDeps) {
  const review: TraceReview = Object.assign(async (...args: Parameters<TraceReview>) => {
    const state = await resolve();
    return state.kind === 'active' ? createJudgeTraceReviewer(state.config, deps)(...args) : false;
  }, {
    available: async () => (await resolve()).kind === 'active',
  });
  const gate: CodeModeGate = async code => {
    const state = await resolve();
    if (state.kind === 'off') return { kind: 'proceed', settle: offSettle };
    if (state.kind === 'active') return createJudgeGate(state.config, deps)(code);
    return { kind: 'blocked', message: 'Code Mode judge configuration is unavailable' };
  };
  return { gate, review };
}

/** The argument-policy guard for every tool type, on the same sinks,
 *  breaker and approval flow as the CLI passthrough. */
export function createToolArgsGuard(deps: ToolHooksDeps): ArgsGuard {
  const { approvalService, auditBuffer, toolMetrics, metrics } = deps;
  return createArgsGuard({
    profile: () => currentCaller()?.profile ?? 'unknown',
    accessPolicy: async configName => await deps.policyStore.effective(configName, currentCaller()?.profile),
    approve: (tool, requireStrong) => approvalService.makeArgsHook(tool, undefined, requireStrong),
    settler: approvalService,
    breaker: deps.breaker,
    audit: entry => auditBuffer.push({ ...entry, ts: Date.now() }),
    metrics: entry => toolMetrics.record(entry),
    decision: e => metrics.policyDecisions.inc(e as unknown as Record<string, string>),
  });
}

export interface ToolHooksDeps {
  /** The server, namespace or CLI of a registered tool. */
  readonly originOf: OriginLookup;
  readonly policyStore: PolicyStore;
  readonly auditBuffer: AuditBuffer;
  readonly toolMetrics: ToolMetrics;
  readonly metrics: PrometheusMetrics;
  readonly breaker: CircuitBreaker;
  readonly approvalService: ApprovalService;
}

/** Slot for recording non-passthrough tool dispatches (mcp_proxy, http, cli)
 *  into AuditBuffer and ToolMetrics once those services are constructed. */
export function createToolCallObserverSlot(): { readonly observe: ToolCallObserver; bind(next: ToolCallObserver): void } {
  let current: ToolCallObserver | undefined;
  return {
    observe: record => { current?.(record); },
    bind: next => { current = next; },
  };
}

export function createToolCallObserver(deps: Pick<ToolHooksDeps, 'auditBuffer' | 'toolMetrics'>): ToolCallObserver {
  return record => {
    deps.auditBuffer.push({
      ts: Date.now(),
      tool: record.tool,
      decision: record.decision,
      ...(record.rule === undefined ? {} : { rule: record.rule }),
      argv_len: record.argv_len,
      ...(record.request_id === undefined ? {} : { request_id: record.request_id }),
    });
    deps.toolMetrics.record({
      tool: record.tool,
      decision: record.decision,
      ...(record.rule === undefined ? {} : { rule: record.rule }),
      ...(record.duration_ms === undefined ? {} : { duration_ms: record.duration_ms }),
    });
  };
}

/** Everything the CLI passthrough consults per call: the policy override
 *  store, audit/metrics sinks, the breaker and the approval flow. */
export function createToolHooks(deps: ToolHooksDeps): ToolHooks {
  const { approvalService, auditBuffer, toolMetrics, metrics, policyStore } = deps;
  return {
    effectivePolicyResolver: async (cfg, profile) => await policyStore.effective(cfg.name, profile),
    auditSink: entry => auditBuffer.push({ ...entry, ts: Date.now() }),
    metricsSink: entry => toolMetrics.record(entry),
    policyDecisionSink: e => metrics.policyDecisions.inc(e as unknown as Record<string, string>),
    circuitBreaker: deps.breaker,
    approvalHookFactory: (tool, { cwd, requireStrong, approvalContext, noGrant }) =>
      approvalService.makeHook(tool, cwd, undefined, requireStrong, approvalContext, noGrant),
    approvalSettler: approvalService,
    cliProfiles: builtinCliProfiles,
  };
}

/** Drivers are built before the store exists, so they get a slot. Guard off: admits
 *  everything. Guard on but unbound: refuses (fail closed) until `bind` runs. */
export function createAdmissionSlot(enabled: boolean): { readonly service: AdmissionService; bind(next: AdmissionService): void } {
  let current: AdmissionService | undefined;
  return {
    service: {
      admit: async input => {
        if (current) return await current.admit(input);
        return { admitted: !enabled };
      },
    },
    bind: next => { current = next; },
  };
}
