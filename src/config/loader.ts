import { splicedockConfigSchema, type SplicedockConfig } from './schema.js';
import { schemaErrorText } from './schema-errors.js';
import { authMintSources } from './tool-credentials.js';
import { AccessPolicyError, createAccessPolicyValidator } from '../services/policy/access.js';
import type { ToolAccessPolicy } from './types.js';
import type { CliProfileRegistry } from '../services/policy/cli/profiles/index.js';
import { KUBECONFIG_RELATIVE_MESSAGE, KUBECONFIG_VAR, kubeconfigIsRelative } from '../services/policy/cli/kubeconfig/path.js';

/** Environment lookup the config rules consult (process.env is passed in by the caller). */
export type ConfigEnv = Readonly<Record<string, string | undefined>>;

/** Every KUBECONFIG value a tool would pass that can be read without a live
 *  call: bare names and env: refs. vault: refs are checked at call time. All
 *  matching refs are returned, so a duplicate declaration cannot hide one. */
function declaredKubeconfigs(
  tool: Extract<SplicedockConfig['tools'][number], { type: 'cli_passthrough' }>,
  env: ConfigEnv,
): readonly (string | undefined)[] {
  return tool.env.flatMap(ref => {
    if (typeof ref === 'string') return ref === KUBECONFIG_VAR ? [env[KUBECONFIG_VAR]] : [];
    if (ref.name !== KUBECONFIG_VAR || !('from' in ref) || !ref.from.startsWith('env:')) return [];
    return [env[ref.from.slice('env:'.length)]];
  });
}

/** Check the access policies on the profile side (`policy_defaults` and every
 *  `profiles.<p>.policy`) against the tools they name, and pre-compile them so
 *  a bad rule fails at config-load time rather than on the first call. */
function validateAccessPolicies(
  config: SplicedockConfig,
  env: ConfigEnv,
  cliProfiles: CliProfileRegistry,
): SplicedockConfig {
  for (const tool of config.tools) {
    if (tool.type === 'cli_passthrough' && declaredKubeconfigs(tool, env).some(kubeconfigIsRelative)) {
      throw new Error(`cli_passthrough '${tool.name}': ${KUBECONFIG_RELATIVE_MESSAGE}`);
    }
  }
  const tools = new Map(config.tools.map(t => [t.name, t]));
  const check = createAccessPolicyValidator(name => tools.get(name), cliProfiles);
  const validateMap = (prefix: string, policies: Readonly<Record<string, ToolAccessPolicy>>): void => {
    for (const [toolName, policy] of Object.entries(policies)) {
      try {
        check(toolName, policy);
      } catch (err) {
        if (err instanceof AccessPolicyError) {
          throw new Error(`${prefix}.${toolName}: ${err.message}`, { cause: err });
        }
        throw err;
      }
    }
  };
  validateMap('policy_defaults', config.policy_defaults);
  for (const [profileName, profile] of Object.entries(config.profiles)) {
    validateMap(`profiles.${profileName}.policy`, profile.policy);
  }
  return config;
}

/**
 * Reject mint bindings that name a provider which is not declared. A typo
 * would otherwise only surface at call time as `unknown_credential_provider`.
 */
function validateCredentialBindings(config: SplicedockConfig): SplicedockConfig {
  const providers = new Set(Object.keys(config.credential_providers));
  const requireProvider = (where: string, name: string): void => {
    if (!providers.has(name)) {
      throw new Error(`${where}: no credential_providers entry named '${name}'`);
    }
  };

  for (const tool of config.tools) {
    if (tool.type === 'mcp_proxy' || tool.type === 'http') {
      for (const { field, mint } of authMintSources(tool.auth)) {
        requireProvider(`tools.${tool.name}.auth.${field}`, mint);
      }
    } else if (tool.type === 'cli_passthrough') {
      for (const ref of tool.env) {
        if (typeof ref !== 'string' && 'mint' in ref) requireProvider(`tools.${tool.name}.env`, ref.mint);
      }
    }
  }
  return config;
}

/**
 * A profile with no `skills` key serves no skills (ADR 0012). Make that an
 * explicit empty list here, before any consumer sees the config, so an absent
 * key can never be mistaken for "no gating" and widen access later.
 */
function applyProfileSkillsDefault(config: SplicedockConfig): SplicedockConfig {
  const profiles = Object.fromEntries(
    Object.entries(config.profiles).map(([name, profile]) => [
      name,
      profile.skills === undefined ? { ...profile, skills: [] } : profile,
    ]),
  );
  return { ...config, profiles };
}

/**
 * Fail closed on agent-authored skills (ADR 0015): a profile that turns on
 * `skill_import` / `skill_learn` needs the matching root configured, else the
 * flag would grant a capability with nowhere safe to write.
 */
function validateAgentSkillFlags(config: SplicedockConfig): SplicedockConfig {
  const flags = [
    { flag: 'skill_import', key: 'import', dir: config.skills.import.dir },
    { flag: 'skill_learn', key: 'learn', dir: config.skills.learn.dir },
  ] as const;
  for (const [name, profile] of Object.entries(config.profiles)) {
    for (const { flag, key, dir } of flags) {
      if (profile[flag] && dir === undefined) {
        throw new Error(`profiles.${name}.${flag} is true but skills.${key}.dir is not configured`);
      }
    }
  }
  return config;
}

/** Validate an already-parsed config document. Parsing (YAML) and reading the
 *  file live in the composition root; `env` is the process environment.
 *  `cliProfiles` must be the registry the runtime uses, so load-time
 *  compilation matches what calls are checked against. */
export function validateConfig(parsed: unknown, env: ConfigEnv, cliProfiles: CliProfileRegistry): SplicedockConfig {
  if (parsed === null || parsed === undefined) {
    throw new Error('Config is empty or contains only comments');
  }
  const result = splicedockConfigSchema.safeParse(parsed);
  if (!result.success) throw new Error(schemaErrorText(result.error, parsed), { cause: result.error });
  const config = applyProfileSkillsDefault(result.data);
  return validateAgentSkillFlags(validateCredentialBindings(validateAccessPolicies(config, env, cliProfiles)));
}
