import type { ToolHooks } from './services/tools/hooks.js';
import type { CircuitBreaker } from './services/policy/breaker/index.js';
import type { ShadowObserver } from './services/shadow/base.js';
import type { ApprovalService } from './services/approvals/base.js';
import type { AuditBuffer } from './services/audit/base.js';
import type { ToolMetrics } from './services/metrics/base.js';
import type { PolicyStore } from './services/policy/base.js';
import type { PrometheusMetrics } from './services/metrics/adapters/prometheus/index.js';
import type { CliPassthroughToolConfig } from './config/types.js';
import { builtinCliProfiles } from './builtin-backends.js';
import { currentCaller } from './common/request/context.js';
import { createArgsGuard, type ArgsGuard } from './services/policy/args/guard.js';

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
  readonly policyStore: PolicyStore;
  readonly auditBuffer: AuditBuffer;
  readonly toolMetrics: ToolMetrics;
  readonly metrics: PrometheusMetrics;
  readonly shadow: ShadowObserver;
  readonly breaker: CircuitBreaker;
  readonly approvalService: ApprovalService;
  readonly profileEnvFor: (tool: string, profile: string) => CliPassthroughToolConfig['env'] | undefined;
}

/** Everything the CLI passthrough consults per call: the policy override
 *  store, audit/metrics/shadow sinks, the breaker and the approval flow. */
export function createToolHooks(deps: ToolHooksDeps): ToolHooks {
  const { approvalService, auditBuffer, toolMetrics, metrics, shadow, policyStore } = deps;
  return {
    effectivePolicyResolver: async (cfg, profile) => await policyStore.effective(cfg.name, profile),
    auditSink: entry => auditBuffer.push({ ...entry, ts: Date.now() }),
    metricsSink: entry => toolMetrics.record(entry),
    observationSink: (e, argv, cwd) => shadow.submit({ tool: e.tool, profile: e.profile, argv, cwd }, e.decision),
    policyDecisionSink: e => metrics.policyDecisions.inc(e as unknown as Record<string, string>),
    circuitBreaker: deps.breaker,
    approvalHookFactory: (tool, { cwd, requireStrong, approvalContext }) =>
      approvalService.makeHook(tool, cwd, undefined, requireStrong, approvalContext),
    approvalSettler: approvalService,
    profileEnvResolver: deps.profileEnvFor,
    cliProfiles: builtinCliProfiles,
  };
}
