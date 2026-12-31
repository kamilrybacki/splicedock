// What a call does, as far as the definition of its tool says (ADR 0024). Of the tools of an MCP server only its review knows more.

import type { CliPassthroughToolConfig, CliToolConfig, HttpToolConfig, McpProxyToolConfig } from '../../../../config/types.js';
import type { GuardedCall } from '../../../mcp-guard/change-lock.js';
import { commandChanges } from '../../../tools/adapters/cli/static.js';
import { printsOutsideText, runChanges } from '../../../tools/adapters/cli/passthrough.js';
import { originOf, type RegistryEntry } from '../../../tools/registry.js';

export function effectOf(
  entry: RegistryEntry, tool: string, args: Readonly<Record<string, unknown>>, stringArgs: Record<string, string>,
): Pick<GuardedCall, 'changes' | 'outsideText' | 'server'> {
  switch (entry.driver) {
    case 'http': {
      const config = entry.config as HttpToolConfig;
      return { changes: config.read_only === undefined ? config.method !== 'GET' : !config.read_only, outsideText: config.outside_text === true };
    }
    case 'cli': {
      const config = entry.config as CliToolConfig;
      return { changes: commandChanges(config, stringArgs), outsideText: printsOutsideText(config) };
    }
    case 'cli_passthrough': {
      const config = entry.config as CliPassthroughToolConfig;
      return { changes: tool.endsWith('__run') && runChanges(config, args['args']), outsideText: tool.endsWith('__run') && printsOutsideText(config) };
    }
    case 'mcp_proxy': {
      const [origin, { outside_text: outsideText }] = [originOf(entry), entry.config as McpProxyToolConfig];
      return { ...(outsideText === undefined ? {} : { outsideText }), server: { subjectKey: `mcp_proxy:${origin}`, tool: tool.replace(`${origin}__`, '') } };
    }
  }
}
