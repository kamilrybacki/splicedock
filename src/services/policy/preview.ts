// Dry run of a cli_passthrough call: what the policy decides about an argv,
// without side effects. Nothing runs and no approval is requested. The command
// whitelist and the circuit breaker are not part of it.

import type { ToolAccessPolicy } from '../../config/types.js';
import { compileArgsPolicy, evaluateArgsPolicy } from './args/evaluate.js';
import { builtinVerdict } from './cli/builtin.js';
import { credentialDenyMessage } from './cli/credential-deny.js';
import type { CliProfile } from './cli/profiles/types.js';
import { evaluatePolicy, type CompiledCliPolicy } from './cli/rules.js';

export interface CallPreview {
  readonly ok: boolean;
  readonly decision: 'allow' | 'approval' | 'deny';
  readonly rule?: string;
  readonly message?: string;
  readonly matched?: string;
}

const deny = (rule: string, message: string): CallPreview => ({ ok: false, decision: 'deny', rule, message });
const approval = (rule: string, matched: string): CallPreview =>
  ({ ok: false, decision: 'approval', rule, matched, message: `'${matched}' waits for a person's approval` });

/** The same for the `cli` rules alone. */
export function previewCli(argv: readonly string[], compiled: CompiledCliPolicy, profile: CliProfile | undefined): CallPreview {
  const builtin = builtinVerdict(argv, profile);
  if (builtin.credentialDeny) return deny('credential_print', credentialDenyMessage(builtin.credentialDeny));
  if (builtin.brokerRequired) return deny('broker_required', 'the gateway never runs this command');
  const result = evaluatePolicy(argv, compiled);
  if (result.ok) {
    return builtin.needsStrong
      ? deny('hard_deny', 'this command runs only when an approval rule covers it')
      : { ok: true, decision: 'allow' };
  }
  const { rule, message, matched } = result;
  if (rule === 'approval_subcommands' || rule === 'approval_subcommand_paths') return approval(rule, matched ?? '');
  return { ok: false, decision: 'deny', rule, message, ...(matched === undefined ? {} : { matched }) };
}

function previewArgs(tool: string, argv: readonly string[], rules: ToolAccessPolicy['args']): CallPreview {
  if (!rules) return { ok: true, decision: 'allow' };
  const result = evaluateArgsPolicy(compileArgsPolicy(rules), tool, { args: argv });
  if (result.decision === 'allow') return { ok: true, decision: 'allow' };
  const rule = `args_policy.${result.rule}`;
  return result.decision === 'approval' ? approval(rule, result.rule) : deny(rule, result.why ?? `the args rule '${result.rule}' denies it`);
}

/** The stricter of the `cli` rules (with the CLI's built-in refusals) and the `args` rules.
 *  `tool` is the name that agents call, for example gh__run. */
export function previewCall(
  tool: string,
  argv: readonly string[],
  compiled: CompiledCliPolicy,
  profile: CliProfile | undefined,
  args: ToolAccessPolicy['args'],
): CallPreview {
  const rank = { allow: 0, approval: 1, deny: 2 } as const;
  const cli = previewCli(argv, compiled, profile);
  const byArgs = previewArgs(tool, argv, args);
  return rank[byArgs.decision] > rank[cli.decision] ? byArgs : cli;
}
