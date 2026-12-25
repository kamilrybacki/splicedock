import type { SplicedockConfig } from './types.js';

type ToolConfig = SplicedockConfig['tools'][number];

/** The names that an entry gives to agents. An MCP server takes the whole prefix. */
function namesOf(tool: ToolConfig): string[] {
  if (tool.type === 'mcp_proxy') return [`${tool.name}__*`];
  if (tool.type === 'cli_passthrough') return [`${tool.name}__help`, `${tool.name}__run`];
  return [`${tool.namespace}__${tool.name}`];
}

/**
 * Leaves out the tools that a later entry with the same name replaces, and names them. Otherwise the parts
 * of the gateway could each pick another entry: one MCP server would list tools and another get the calls.
 */
export function withoutReplacedTools(tools: readonly ToolConfig[]): { tools: ToolConfig[]; repeated: string[] } {
  const last = new Map(tools.flatMap(tool => namesOf(tool).map(name => [name, tool] as const)));
  const repeated = tools.flatMap(tool => namesOf(tool).filter(name => last.get(name) !== tool));
  return { tools: tools.filter(tool => namesOf(tool).some(name => last.get(name) === tool)), repeated: [...new Set(repeated)] };
}
