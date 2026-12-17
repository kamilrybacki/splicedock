// Config fixtures built through the real schema.
//
// A hand-written object literal typed as `CliPassthroughToolConfig` can carry keys the schema
// rejects (e.g. the removed top-level `deny_subcommands` / `policy`) and miss defaults the
// loader fills in. Parsing here makes a fixture exactly what the loader would hand the
// runtime, so a stale fixture fails loudly instead of silently testing a dead code path.
import type { z } from 'zod';
import {
  cliToolPolicySchema,
  commandProviderSchema,
  profileSchema,
  splicedockConfigSchema,
  toolSchema,
} from '../../src/config/schema.js';
import type {
  CliPassthroughToolConfig,
  CliToolPolicy,
  CommandProviderConfig,
  McpProxyToolConfig,
  ProfileConfig,
  SplicedockConfig,
} from '../../src/config/schema.js';

type ToolInput = z.input<typeof toolSchema>;
type InputOf<T extends ToolInput['type']> = Omit<Extract<ToolInput, { type: T }>, 'type'>;

export function cliPassthroughTool(input: InputOf<'cli_passthrough'>): CliPassthroughToolConfig {
  const parsed = toolSchema.parse({ type: 'cli_passthrough', ...input });
  if (parsed.type !== 'cli_passthrough') throw new Error(`expected cli_passthrough, got ${parsed.type}`);
  return parsed;
}

export function mcpProxyTool(input: InputOf<'mcp_proxy'>): McpProxyToolConfig {
  const parsed = toolSchema.parse({ type: 'mcp_proxy', ...input });
  if (parsed.type !== 'mcp_proxy') throw new Error(`expected mcp_proxy, got ${parsed.type}`);
  return parsed;
}

export function cliPolicy(input: z.input<typeof cliToolPolicySchema>): CliToolPolicy {
  return cliToolPolicySchema.parse(input);
}

export function profileConfig(input: z.input<typeof profileSchema>): ProfileConfig {
  return profileSchema.parse(input);
}

/** A whole config as the loader would hand it over: defaults filled for everything omitted. */
export function splicedockConfig(input: z.input<typeof splicedockConfigSchema> = {}): SplicedockConfig {
  return splicedockConfigSchema.parse(input);
}

/** A credential command provider as the loader would hand it over: defaults filled. */
export function commandProvider(input: z.input<typeof commandProviderSchema>): CommandProviderConfig {
  return commandProviderSchema.parse(input);
}
