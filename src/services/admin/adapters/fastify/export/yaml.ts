import * as yaml from 'js-yaml';
import type { RegistryEntry } from '../../../../tools/registry.js';
import type { ToolRegistry } from '../../../../tools/registry.js';
import type { ProfileRegistry } from '../../../../profiles/registry.js';
import type { SplicedockConfig, ToolConfig } from '../../../../../config/types.js';

const DUMP_OPTS: yaml.DumpOptions = { indent: 2, lineWidth: 120, noRefs: true };

/** Serialise complete profile manifests, never catalog metadata such as source
 * or revision. */
function profilesToObject(
  profiles: Array<{ name: string; tools: string[]; skills?: string[]; enable_code_mode?: boolean; skill_import?: boolean; skill_learn?: boolean }>,
): Record<string, { tools: string[]; skills?: string[]; enable_code_mode: boolean; skill_import?: true; skill_learn?: true }> {
  const obj = Object.create(null) as Record<string, { tools: string[]; skills?: string[]; enable_code_mode: boolean; skill_import?: true; skill_learn?: true }>;
  for (const profile of profiles) {
    obj[profile.name] = {
      tools: profile.tools,
      ...(profile.skills && profile.skills.length > 0 ? { skills: profile.skills } : {}),
      enable_code_mode: profile.enable_code_mode === true,
      ...(profile.skill_import === true ? { skill_import: true as const } : {}),
      ...(profile.skill_learn === true ? { skill_learn: true as const } : {}),
    };
  }
  return obj;
}

/** An MCP server or a CLI is one entry in the configuration, however many tools it has. */
const configsOf = (entries: readonly RegistryEntry[]): ToolConfig[] => [...new Set(entries.map(({ config }) => config))];

export function exportToolsYaml(entries: RegistryEntry[]): string {
  return yaml.dump({ tools: configsOf(entries) }, DUMP_OPTS);
}

export function exportProfilesYaml(registry: ProfileRegistry): string {
  const profiles = profilesToObject(registry.getAllProfiles());
  return yaml.dump({ profiles }, DUMP_OPTS);
}

export function exportFullManifest(
  toolReg: ToolRegistry,
  profileReg: ProfileRegistry,
  serverConfig: SplicedockConfig['server'],
): string {
  const tools = configsOf(toolReg.getAllTools());
  const profiles = profilesToObject(profileReg.getAllProfiles());
  // Omit credential-locating keys (admin token env/file refs, metrics scrape
  // token env) so the manifest export never reveals where secrets live.
  const {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    admin_token_env: _adminEnv,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    admin_tokens: _adminTokens,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    metrics_token_env: _metricsEnv,
    ...safeServerConfig
  } = serverConfig;

  return yaml.dump(
    { server: safeServerConfig, profiles, tools },
    DUMP_OPTS,
  );
}
