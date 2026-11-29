// Access policy resolution: which ToolAccessPolicy applies to a call to
// `tool` made on `profile`. File-side sources only; DB overrides are layered
// on top by PolicyStore.
//
//   profiles.<profile>.policy.<tool>   (replaces the default entry whole)
//   policy_defaults.<tool>
//
// Stored overrides written before 3.0.0 hold a flat CliToolPolicy. They are
// normalised on read so existing databases keep working.

import { toolAccessPolicySchema, type ToolConfig } from '../../config/schema.js';
import type { ProfileConfig, ToolAccessPolicy } from '../../config/types.js';
import { logger } from '../../common/logger.js';
import { compileArgsPolicy } from './args/evaluate.js';
import { compilePolicy, PolicyCompileError } from './cli/rules.js';
import type { CliProfileRegistry } from './cli/profiles/index.js';

const ACCESS_KEYS = new Set(['cli', 'args', 'require_strong']);
const DROPPED_LEGACY_KEYS = ['value_flags', 'boolean_flags', 'on_violation'] as const;

export type FilePolicySource = (tool: string, profile?: string) => ToolAccessPolicy | undefined;

export interface PolicyDefaultsRef {
  current: Readonly<Record<string, ToolAccessPolicy>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Bring a stored policy row into the ToolAccessPolicy shape. Returns null
 *  (and logs) when the row cannot be used; callers then ignore it. */
export function normalizeStoredPolicy(raw: unknown, where: string): ToolAccessPolicy | null {
  if (!isRecord(raw)) {
    logger.error('stored policy is not an object; ignoring', { where });
    return null;
  }
  const keys = Object.keys(raw);
  const isAccessShape = keys.length > 0 && keys.every(key => ACCESS_KEYS.has(key));
  let candidate: unknown = raw;
  if (!isAccessShape && keys.length > 0) {
    const legacy = { ...raw };
    const dropped = DROPPED_LEGACY_KEYS.filter(key => Object.hasOwn(legacy, key));
    for (const key of dropped) delete legacy[key];
    if (dropped.length) {
      logger.warn('stored policy uses keys removed in 3.0.0; they are ignored', { where, keys: dropped });
    }
    candidate = { cli: legacy };
  }
  const parsed = toolAccessPolicySchema.safeParse(candidate);
  if (!parsed.success) {
    logger.error('stored policy is invalid; ignoring', {
      where,
      issues: parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`),
    });
    return null;
  }
  return parsed.data;
}

/** File policy for (tool, profile): the profile's entry when it has one,
 *  otherwise the default entry. */
export function createFilePolicySource(
  getProfile: (name: string) => Partial<Pick<ProfileConfig, 'policy'>> | undefined,
  defaults: PolicyDefaultsRef,
): FilePolicySource {
  return (tool, profile) => {
    const own = profile ? getProfile(profile)?.policy : undefined;
    if (own && Object.hasOwn(own, tool)) return own[tool];
    return Object.hasOwn(defaults.current, tool) ? defaults.current[tool] : undefined;
  };
}

/** A policy that does not fit the tool it names. */
export class AccessPolicyError extends Error {}

export type AccessPolicyValidator = (tool: string, policy: ToolAccessPolicy) => void;

/** Throws AccessPolicyError when `policy` cannot apply to `tool`: unknown
 *  tool, `cli` rules on a tool that is not cli_passthrough, an args `tool`
 *  glob outside mcp_proxy, or rules that do not compile. */
export function createAccessPolicyValidator(
  lookup: (name: string) => ToolConfig | undefined,
  cliProfiles: CliProfileRegistry,
): AccessPolicyValidator {
  return (name, policy) => {
    const tool = lookup(name);
    if (!tool) throw new AccessPolicyError(`no tool named '${name}'`);
    if (policy.cli !== undefined) {
      if (tool.type !== 'cli_passthrough') {
        throw new AccessPolicyError(`'cli' rules apply to cli_passthrough tools only (this one is ${tool.type})`);
      }
      try {
        compilePolicy(policy.cli, {
          profile: cliProfiles.profileFor(tool.command),
          knownSubcommands: tool.known_subcommands,
          flags: { value_flags: tool.value_flags, boolean_flags: tool.boolean_flags },
        });
      } catch (err) {
        if (err instanceof PolicyCompileError) throw new AccessPolicyError(`cli: ${err.message}`, { cause: err });
        throw err;
      }
    }
    if (policy.args !== undefined) {
      const globbed = policy.args.rules.findIndex(rule => rule.tool !== undefined);
      if (globbed >= 0 && tool.type !== 'mcp_proxy') {
        throw new AccessPolicyError(`args.rules[${globbed}].tool: a tool glob applies to mcp_proxy tools only (this one is ${tool.type})`);
      }
      try {
        compileArgsPolicy(policy.args);
      } catch (err) {
        throw new AccessPolicyError(`args: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
      }
    }
  };
}
