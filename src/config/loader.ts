import { splicedockConfigSchema, type SplicedockConfig } from './schema.js';
import { authMintSources, toolLevelMintIssues } from './tool-credentials.js';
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
 * Reject credential bindings that cannot be honoured. A typo in the tool or
 * provider name would otherwise fail open: the profile keeps the shared
 * tool-level credential, or a mint silently never happens.
 *
 * `mint:` needs a caller identity, so it is refused everywhere credentials are
 * resolved without one: tool-level `auth`, tool-level `env` (resolved at
 * startup) and startup tool discovery.
 */
function validateCredentialBindings(config: SplicedockConfig): SplicedockConfig {
  const tools = new Map(config.tools.map(t => [t.name, t]));
  const providers = new Set(Object.keys(config.credential_providers));
  const requireProvider = (where: string, name: string): void => {
    if (!providers.has(name)) {
      throw new Error(`${where}: no credential_providers entry named '${name}'`);
    }
  };

  for (const tool of config.tools) {
    const [mintIssue] = toolLevelMintIssues(tool);
    if (mintIssue) throw new Error(mintIssue.message);
  }

  const validateMap = (prefix: string, credentials: SplicedockConfig['profiles'][string]['credentials']): void => {
    for (const [toolName, credential] of Object.entries(credentials)) {
      const where = `${prefix}.${toolName}`;
      const tool = tools.get(toolName);
      if (!tool) {
        throw new Error(`${where}: no tool named '${toolName}'`);
      }
      if (credential.auth !== undefined && tool.type !== 'mcp_proxy' && tool.type !== 'http') {
        throw new Error(`${where}: 'auth' is only valid for mcp_proxy and http tools (this one is ${tool.type})`);
      }
      if (credential.env !== undefined && tool.type !== 'cli_passthrough') {
        throw new Error(`${where}: 'env' is only valid for cli_passthrough tools (this one is ${tool.type})`);
      }
      for (const { field, mint } of credential.auth ? authMintSources(credential.auth) : []) {
        requireProvider(`${where}.auth.${field}`, mint);
      }
      for (const ref of credential.env ?? []) {
        if (typeof ref !== 'string' && 'mint' in ref) requireProvider(`${where}.env`, ref.mint);
      }
    }
  };

  validateMap('credential_defaults', config.credential_defaults);
  for (const [profileName, profile] of Object.entries(config.profiles)) {
    validateMap(`profiles.${profileName}.credentials`, profile.credentials);
  }
  return config;
}

/** Validate an already-parsed config document. Parsing (YAML) and reading the
 *  file live in the composition root; `env` is the process environment. */
/** Validate a parsed config. `cliProfiles` must be the registry the runtime
 *  uses, so load-time compilation matches what calls are checked against. */
export function validateConfig(parsed: unknown, env: ConfigEnv, cliProfiles: CliProfileRegistry): SplicedockConfig {
  if (parsed === null || parsed === undefined) {
    throw new Error('Config is empty or contains only comments');
  }
  const config = splicedockConfigSchema.parse(parsed);
  return validateCredentialBindings(validateAccessPolicies(config, env, cliProfiles));
}
