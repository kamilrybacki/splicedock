import type { ApprovalVerdict } from '../policy/cli/rules.js';
import type { ArgsGuardOutcome, ArgsSettle } from '../policy/args/guard.js';
import { canonicalJson } from '../policy/args/canonical.js';
import type { ApprovalSettler, AuditSink, PolicyDecisionEvent } from '../tools/hooks.js';
import type { JudgeConfig, JudgeVerdict, ScriptJudge } from './judge.js';

export const CODE_MODE_TOOL = 'code_mode__execute';
const RULE = 'llm_judge';
const RULE_OBSERVED = 'llm_judge_observed';

export interface CodeModeGateDeps {
  readonly config: JudgeConfig;
  readonly judge: ScriptJudge;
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

  return async code => {
    if (!inScope()) return proceed();
    const outcome = await judged(code);
    if (outcome.verdict === 'allow') {
      emit('allow', RULE);
      return proceed();
    }
    if (deps.config.mode === 'observe') {
      emit('approval_required', RULE_OBSERVED);
      return proceed();
    }
    return escalateToHuman(code, outcome.reason);
  };

  async function escalateToHuman(code: string, reason: string): Promise<ArgsGuardOutcome> {
    if (!deps.approve) {
      emit('deny', RULE);
      return blocked('Code Mode script needs human review, but approvals are not available');
    }
    const verdict = await deps.approve(CODE_MODE_TOOL, false)(canonicalJson({ code }), RULE);
    if (verdict.approved) {
      emit('approved', 'approval');
      deps.audit?.({ tool: CODE_MODE_TOOL, decision: 'allow', rule: RULE, argv_len: 1 });
      return proceed(settleFor(verdict.id, deps.settler));
    }
    if (!('id' in verdict)) {
      emit('deny', RULE);
      deps.audit?.({ tool: CODE_MODE_TOOL, decision: 'deny', rule: RULE, argv_len: 1 });
      return blocked('Code Mode script needs human review, but no approval can be requested without a profile token');
    }
    emit('approval_required', RULE);
    deps.audit?.({ tool: CODE_MODE_TOOL, decision: 'deny', rule: RULE, argv_len: 1 });
    const ttl = Math.max(0, Math.round((verdict.expires_at - now()) / 1000));
    const payload = { ...(verdict.payload ?? { approval_id: verdict.id }), judge_reason: reason };
    return blocked(
      `Approval required: ${JSON.stringify(payload)}. ` +
        `Retry the SAME script within ${ttl}s after approval (approval id: ${verdict.id}).`,
    );
  }
}
