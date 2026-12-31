import type { CliPassthroughToolConfig, ToolAccessPolicy } from '../../config/types.js';
import type { CircuitBreaker } from '../policy/breaker/index.js';
import type { ApprovalHook } from '../policy/cli/rules.js';
import type { CliProfileRegistry } from '../policy/cli/profiles/index.js';

/** When a PolicyStore is wired (admin webui mode) it provides the effective
 *  policy per call; absent, the config's own `policy` field is used. */
/** The caller's whole access policy for a cli_passthrough tool: `cli` rules are
 *  compiled, `require_strong` makes every approval it raises need strong consent. */
export type EffectivePolicyResolver = (config: CliPassthroughToolConfig, profile?: string) => ToolAccessPolicy | undefined | Promise<ToolAccessPolicy | undefined>;

/** Sinks never receive argv content: only tool, rule id, decision and argv length.
 *  `approval`: the call did not run, it waits for a person. */
export type AuditSink = (entry: {
  tool: string;
  decision: 'allow' | 'deny' | 'approval';
  rule?: string;
  argv_len: number;
}) => void;

export type MetricsSink = (args: {
  tool: string;
  decision: 'allow' | 'deny';
  rule?: string;
  duration_ms?: number;
}) => void;

/** Non-sensitive call record emitted for every non-passthrough MCP tool dispatch. */
export interface ToolCallRecord {
  readonly tool: string;
  readonly decision: 'allow' | 'deny';
  readonly rule?: string;
  readonly argv_len: number;
  readonly duration_ms?: number;
  readonly request_id?: string;
}

export type ToolCallObserver = (record: ToolCallRecord) => void;

export interface PolicyDecisionEvent {
  tool: string;
  profile: string;
  decision: 'allow' | 'deny' | 'approval_required' | 'approved';
  /** Rule CATEGORY only (never argv values); 'none' for plain allow, 'approval' when an approval was reserved. */
  rule: string;
}

/** `ctx.cwd` is the realpath of the directory the command will be spawned in;
 *  approvals are bound to it. With `noGrant`, a person has to look at this very call: no standing
 *  grant counts for it, and none is learned from it. */
export type ApprovalHookFactory = (toolName: string, ctx: { cwd: string; requireStrong?: boolean; approvalContext?: string; noGrant?: boolean }) => ApprovalHook;

/** Settles a reservation made by the approval hook: `finalize` once the child
 *  process has spawned (the approval is spent, whatever the exit code),
 *  `release` only after a confirmed pre-spawn failure. Unsettled reservations
 *  expire in the approval service and are never refunded. A half-open breaker
 *  counts a recovery probe only on a successful `finalize`, never on reserve. */
export interface ApprovalSettler {
  /** True only for the one call that moved the reservation to consumed. */
  finalize(id: string): Promise<boolean>;
  release(id: string): Promise<unknown>;
  executionResult?(id: string, success: boolean): Promise<void>;
}

/** Everything the CLI passthrough needs from the outside. Every field is
 *  optional: an absent hook means the built-in default (no override, no sink). */
export interface ToolHooks {
  readonly effectivePolicyResolver?: EffectivePolicyResolver;
  readonly auditSink?: AuditSink;
  readonly metricsSink?: MetricsSink;
  readonly policyDecisionSink?: (e: PolicyDecisionEvent) => void;
  readonly circuitBreaker?: CircuitBreaker;
  readonly approvalHookFactory?: ApprovalHookFactory;
  readonly approvalSettler?: ApprovalSettler;
  /** Per-CLI rules (gh, kubectl, ...). Absent: no CLI gets profile rules. */
  readonly cliProfiles?: CliProfileRegistry;
}
