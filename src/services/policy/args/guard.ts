import { logger } from '../../../common/logger.js';
import { currentCaller } from '../../../common/request/context.js';
import type { CircuitBreaker } from '../breaker/index.js';
import type { ApprovalVerdict } from '../cli/rules.js';
import type { ApprovalSettler, AuditSink, MetricsSink, PolicyDecisionEvent } from '../../tools/hooks.js';
import { compileArgsPolicy, evaluateArgsPolicy } from './evaluate.js';
import type { ToolAccessPolicy } from '../../../config/types.js';

export interface ArgsGuardCall {
  /** Exposed MCP tool name: matched by rule `tool` globs, recorded on approvals. */
  readonly tool: string;
  /** Config name of the tool: the key its access policy is stored under. */
  readonly configName: string;
  readonly args: Record<string, unknown>;
  /** Set for a call that Code Mode preflight only simulates. Deny rules block either way.
   *  `observe`: nothing is sent afterwards, so an approval rule holds nothing.
   *  `enforce`: the real run follows, so the approval must exist now, before anything is
   *  sent. The reservation is the caller's to give back (`preSendFailure`) before that run. */
  readonly simulated?: 'observe' | 'enforce';
  /** Why the call fails whatever a person decides. Nobody is asked to approve such a call. */
  readonly refusal?: () => Promise<CallRefusal | undefined>;
}

export interface CallRefusal {
  readonly rule: string;
  readonly text: string;
}
/** The rule of a refusal that no policy made: the arguments do not fit the tool. */
export const INVALID_ARGUMENTS = 'invalid_arguments';

/** Settles the approval reserved for an approved call. All no-ops without one. */
export interface ArgsSettle {
  /** The request is about to leave: the approval is spent. */
  dispatched(): Promise<void>;
  /** Confirmed failure before anything was sent: give the approval back. */
  preSendFailure(): Promise<void>;
  /** Final outcome, for the breaker's recovery probe. */
  result(success: boolean): Promise<void>;
}

export type ArgsGuardOutcome =
  | { kind: 'proceed'; settle: ArgsSettle }
  | { kind: 'blocked'; message: string };

export type ArgsGuard = (call: ArgsGuardCall) => Promise<ArgsGuardOutcome>;

export interface ArgsGuardDeps {
  readonly profile: () => string;
  /** The caller's access policy for a tool (profile entry, default or override). */
  readonly accessPolicy: (configName: string) => Promise<ToolAccessPolicy | undefined>;
  readonly approve?: (tool: string, requireStrong: boolean) => (canonical: string, matched: string) => Promise<ApprovalVerdict>;
  readonly settler?: ApprovalSettler;
  readonly breaker?: CircuitBreaker;
  readonly audit?: AuditSink;
  readonly metrics?: MetricsSink;
  readonly decision?: (e: PolicyDecisionEvent) => void;
  readonly now?: () => number;
}

const NOOP_SETTLE: ArgsSettle = {
  dispatched: async () => undefined,
  preSendFailure: async () => undefined,
  result: async () => undefined,
};

const ruleId = (label: string): string => `args_policy.${label}`;
const proceed = (settle: ArgsSettle = NOOP_SETTLE): ArgsGuardOutcome => ({ kind: 'proceed', settle });
const blocked = (message: string): ArgsGuardOutcome => ({ kind: 'blocked', message });
const denied = (label: string, why?: string): ArgsGuardOutcome => blocked(`Denied by policy.${ruleId(label)}${why ? `: ${why}` : ''}`);

function settleFor(id: string, settler: ApprovalSettler | undefined): ArgsSettle {
  if (!settler) return NOOP_SETTLE;
  return {
    dispatched: async () => { await settler.finalize(id); },
    preSendFailure: async () => { await settler.release(id); },
    result: async ok => { await settler.executionResult?.(id, ok); },
  };
}

/** Builds the argument guard run before every tool call. Audit and
 *  metrics carry rule labels and counts only, never argument values. */
export function createArgsGuard(deps: ArgsGuardDeps): ArgsGuard {
  const now = deps.now ?? Date.now;

  const breakerOk = async (deny: boolean): Promise<boolean> => {
    try {
      if (deny) await deps.breaker?.securityDenial(currentCaller());
      else await deps.breaker?.record(currentCaller(), false);
      return true;
    } catch {
      return deps.breaker?.config.mode === 'observe';
    }
  };

  const emit = (tool: string, configName: string, decision: 'deny' | 'approval_required', rule: string, argc: number): void => {
    deps.decision?.({ tool, profile: deps.profile(), decision, rule });
    deps.audit?.({ tool: configName, decision: decision === 'deny' ? 'deny' : 'approval', rule, argv_len: argc });
    deps.metrics?.({ tool: configName, decision: 'deny', rule });
    if (decision === 'deny') logger.warn('args policy deny', { tool, rule, argv_len: argc });
  };

  return async ({ tool, configName, args, simulated, refusal }) => {
    const access = await deps.accessPolicy(configName);
    if (!access?.args) return proceed();
    const result = evaluateArgsPolicy(compileArgsPolicy(access.args), tool, args);
    if (result.decision === 'allow') return proceed();
    const argc = Object.keys(args).length;
    const rule = ruleId(result.rule);
    if (result.decision === 'deny') {
      if (!await breakerOk(true)) return blocked('breaker_unavailable');
      emit(tool, configName, 'deny', rule, argc);
      return denied(result.rule, result.why);
    }
    if (simulated === 'observe') return proceed();
    const refused = await refusal?.();
    if (refused) {
      if (!await breakerOk(refused.rule !== INVALID_ARGUMENTS)) return blocked('breaker_unavailable');
      emit(tool, configName, 'deny', refused.rule, argc);
      return blocked(refused.text);
    }
    if (!deps.approve) {
      emit(tool, configName, 'deny', rule, argc);
      return denied(result.rule);
    }
    const verdict = await deps.approve(tool, access.require_strong === true)(result.canonical, result.rule);
    if (verdict.approved && simulated) return proceed(settleFor(verdict.id, deps.settler));
    if (verdict.approved) return approvedOutcome(tool, configName, rule, verdict.id, argc);
    if (!('id' in verdict)) {
      emit(tool, configName, 'deny', rule, argc);
      return denied(result.rule);
    }
    if (!await breakerOk(false)) return blocked('breaker_unavailable');
    emit(tool, configName, 'approval_required', rule, argc);
    const ttl = Math.max(0, Math.round((verdict.expires_at - now()) / 1000));
    return blocked(
      `Approval required: ${JSON.stringify(verdict.payload ?? { approval_id: verdict.id })}. ` +
        `Retry the SAME arguments within ${ttl}s after approval (approval id: ${verdict.id}).`,
    );
  };

  async function approvedOutcome(tool: string, configName: string, rule: string, id: string, argc: number): Promise<ArgsGuardOutcome> {
    if (!await breakerOk(false)) {
      try { await deps.settler?.release(id); } catch { /* the reservation expires on its own */ }
      return blocked('breaker_unavailable');
    }
    deps.decision?.({ tool, profile: deps.profile(), decision: 'approved', rule: 'approval' });
    deps.audit?.({ tool: configName, decision: 'allow', rule, argv_len: argc });
    return proceed(settleFor(id, deps.settler));
  }
}
