import { readFileSync } from 'node:fs';
import { loadYamlDocument } from './yaml-load.js';
import { builtinCliProfiles } from './builtin-backends.js';
import { logger } from './common/logger.js';
import { ignoredKeys } from './config/ignored-keys.js';
import { withoutReplacedTools } from './config/repeated-tools.js';
import { validateConfig } from './config/loader.js';
import type { SplicedockConfig } from './config/types.js';
import type { CliProfileRegistry } from './services/policy/cli/profiles/index.js';

/** Parse YAML text (JSON schema: plain JSON types only) and validate it against the process environment. */
export function parseConfig(
  raw: string,
  env: NodeJS.ProcessEnv = process.env,
  cliProfiles: CliProfileRegistry = builtinCliProfiles,
): SplicedockConfig {
  const document = loadYamlDocument(raw);
  const config = validateConfig(document, env, cliProfiles);
  const keys = ignoredKeys(document, config);
  if (keys.length > 0) logger.warn('config keys ignored', { keys });
  const { tools, repeated } = withoutReplacedTools(config.tools);
  if (repeated.length > 0) logger.warn('config tools share a name, the last one is used', { names: repeated });
  return { ...config, tools };
}

export function loadConfig(
  path: string,
  env: NodeJS.ProcessEnv = process.env,
  cliProfiles: CliProfileRegistry = builtinCliProfiles,
): SplicedockConfig {
  try {
    return parseConfig(readFileSync(path, 'utf8'), env, cliProfiles);
  } catch (err) {
    throw new Error(`Failed to load config from ${path}: ${(err as Error).message}`, { cause: err });
  }
}
