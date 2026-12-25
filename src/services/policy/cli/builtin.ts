// Refusals that come with a CLI's profile, not with a policy: no rule and no
// ordinary approval lifts them. Shared by the live call and the dry run, so
// both give the same answer.

import { findCredentialDeny, type CredentialPrintDeny } from './credential-deny.js';
import { extractSubcommandPaths, flagTableFor } from './flags/arity.js';
import type { CliProfile } from './profiles/types.js';

export interface BuiltinVerdict {
  /** The command exists to print a credential (`gh auth token`, `--jq env.X`). */
  readonly credentialDeny?: CredentialPrintDeny;
  /** The CLI's profile refuses the command outright (`gh api`), or argv is too ambiguous to tell. */
  readonly brokerRequired: boolean;
  /** The command runs only with a strong approval that the tool's policy asks for (`gh repo delete`). */
  readonly needsStrong: boolean;
}

export function builtinVerdict(argv: readonly string[], profile: CliProfile | undefined): BuiltinVerdict {
  const table = flagTableFor(profile);
  const credentialDeny = findCredentialDeny(argv, profile?.credentialDenies, { table, knownCommands: profile?.knownCommands });
  const { requiresBroker, strongApprovalPaths } = profile ?? {};
  if (!requiresBroker && !strongApprovalPaths) return { credentialDeny, brokerRequired: false, needsStrong: false };
  const paths = extractSubcommandPaths(argv, table);
  return {
    credentialDeny,
    brokerRequired: !paths || Boolean(requiresBroker && paths.some(requiresBroker)),
    needsStrong: Boolean(strongApprovalPaths && paths?.some(strongApprovalPaths)),
  };
}
