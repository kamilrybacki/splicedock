import type { ApprovalVerdict } from '../policy/cli/rules.js';
import type { ArgsGuardOutcome, ArgsSettle } from '../policy/args/guard.js';
import { canonicalJson } from '../policy/args/canonical.js';
import type { ApprovalSettler, AuditSink, PolicyDecisionEvent } from '../tools/hooks.js';
import { DEFAULT_MAX_STATIC_CALLS, type JudgeConfig, type JudgeVerdict, type ScriptJudge } from './judge.js';
import { analyzeScript, readOnlyMatcher, type OriginLookup } from './static-check.js';

export const CODE_MODE_TOOL = 'code_mode__execute';
const RULE = 'llm_judge';
const RULE_OBSERVED = 'llm_judge_observed';
const RULE_STATIC = 'static_check';
const RULE_STATIC_OBSERVED = 'static_check_observed';
const RULE_DISAGREE = 'llm_static_disagree';
const MAX_REASONS_CHARS = 600;

export interface CodeModeGateDeps {
  readonly config: JudgeConfig;
  readonly judge: ScriptJudge;
  readonly originOf?: OriginLookup;
  readonly profile: () => string;
  readonly approve?: (tool: string, requireStrong: boolean) => (canonical: string, matched: string) => Promise<ApprovalVerdict>;
  readonly settler?: ApprovalSettler;
  readonly audit?: AuditSink;
  readonly decision?: (e: PolicyDecisionEvent) => void;
  readonly now?: () => number;
}

const NOOP_SETTLE: ArgsSettle = {
  dispatched: async () => undefined,
  preSendFailure: async () => undefined,
  result: async () => undefined,
};

const proceed = (settle: ArgsSettle = NOOP_SETTLE): ArgsGuardOutcome => ({ kind: 'proceed', settle });
const blocked = (message: string): ArgsGuardOutcome => ({ kind: 'blocked', message });

function settleFor(id: string, settler: ApprovalSettler | undefined): ArgsSettle {
  if (!settler) return NOOP_SETTLE;
  return {
    dispatched: async () => { await settler.finalize(id); },
    preSendFailure: async () => { await settler.release(id); },
    result: async ok => { await settler.executionResult?.(id, ok); },
  };
}

/** Gate run before a Code Mode script executes. The judge only ever lets a
 *  script through or sends it to a human; approval stays a human decision and
 *  is bound to the exact script text. */
export function createCodeModeGate(deps: CodeModeGateDeps): (code: string) => Promise<ArgsGuardOutcome> {
  const now = deps.now ?? Date.now;
  const emit = (decision: PolicyDecisionEvent['decision'], rule: string): void => {
    deps.decision?.({ tool: CODE_MODE_TOOL, profile: deps.profile(), decision, rule });
  };

  const inScope = (): boolean => deps.config.profiles === undefined || deps.config.profiles.includes(deps.profile());

  const judged = async (code: string): Promise<JudgeVerdict> => {
    try { return await deps.judge(code); } catch { return { verdict: 'escalate', reason: 'judge_unavailable' }; }
  };

  const isReadOnly = readOnlyMatcher(deps.config.readOnlyTools ?? [], deps.originOf);
  const maxCalls = deps.config.maxStaticCalls ?? DEFAULT_MAX_STATIC_CALLS;

  return async code => {
    if (!inScope()) return proceed();
    // The static check can only tighten: a script it cannot prove read-only never
    // reaches the model's `allow`, so the model cannot talk a human out of the loop.
    let report: { clean: boolean; reasons: readonly string[] };
    try {
      report = analyzeScript(code, { isReadOnly, maxCalls });
    } catch {
      report = { clean: false, reasons: ['analyzer_error'] };
    }
    const staticReasons = report.reasons.join(', ').slice(0, MAX_REASONS_CHARS);
    if (deps.config.mode === 'observe') return observe(code, report.clean);
    if (!report.clean) return escalateToHuman(code, RULE_STATIC, { static_reasons: staticReasons });
    const outcome = await judged(code);
    if (outcome.verdict === 'allow') {
      emit('allow', RULE);
      return proceed();
    }
    return escalateToHuman(code, RULE, { judge_reason: outcome.reason });
  };

  async function observe(code: string, staticClean: boolean): Promise<ArgsGuardOutcome> {
    const outcome = await judged(code);
    if (!staticClean) emit('approval_required', RULE_STATIC_OBSERVED);
    if (outcome.verdict !== 'allow') emit('approval_required', RULE_OBSERVED);
    else if (!staticClean) emit('approval_required', RULE_DISAGREE);
    else emit('allow', RULE);
    return proceed();
  }

  async function escalateToHuman(code: string, rule: string, detail: Readonly<Record<string, string>>): Promise<ArgsGuardOutcome> {
    if (!deps.approve) {
      emit('deny', rule);
      return blocked('Code Mode script needs human review, but approvals are not available');
    }
    const verdict = await deps.approve(CODE_MODE_TOOL, false)(canonicalJson({ code }), rule);
    if (verdict.approved) {
      emit('approved', 'approval');
      deps.audit?.({ tool: CODE_MODE_TOOL, decision: 'allow', rule, argv_len: 1 });
      return proceed(settleFor(verdict.id, deps.settler));
    }
    if (!('id' in verdict)) {
      emit('deny', rule);
      deps.audit?.({ tool: CODE_MODE_TOOL, decision: 'deny', rule, argv_len: 1 });
      return blocked('Code Mode script needs human review, but no approval can be requested without a profile token');
    }
    emit('approval_required', rule);
    deps.audit?.({ tool: CODE_MODE_TOOL, decision: 'approval', rule, argv_len: 1 });
    const ttl = Math.max(0, Math.round((verdict.expires_at - now()) / 1000));
    const payload = { ...(verdict.payload ?? { approval_id: verdict.id }), ...detail };
    return blocked(
      `Approval required: ${JSON.stringify(payload)}. ` +
        `Retry the SAME script within ${ttl}s after approval (approval id: ${verdict.id}).`,
    );
  }
}
