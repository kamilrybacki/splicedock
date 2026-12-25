import type { ToolConfig } from '../../config/types.js';

import type { McpToolDef } from '../../contracts/internal/mcp/tool.js';
export type { McpToolDef } from '../../contracts/internal/mcp/tool.js';

export interface RegistryEntry {
  id: string;
  driver: 'mcp_proxy' | 'http' | 'cli' | 'cli_passthrough';
  source: 'file' | 'runtime';
  config: ToolConfig;
  mcpDef: McpToolDef;
}

/** The MCP server, the namespace or the command that a tool belongs to. All of them may contain `__`, so its id does not tell. */
export function originOf({ config }: Pick<RegistryEntry, 'config'>): string {
  return 'namespace' in config ? config.namespace : config.name;
}

export class ToolRegistry {
  private fileTools = new Map<string, RegistryEntry>();
  private runtimeTools = new Map<string, RegistryEntry>();
  /** What the MCP servers offer. Kept apart: a tool that is configured keeps its name when a server has one of the same name. */
  private upstreamTools = new Map<string, RegistryEntry>();
  private mutationCount = 0;
  private revisionCount = 0;

  /** Bumped on every runtime-set change; lets a resync detect a concurrent local write. */
  get mutations(): number { return this.mutationCount; }

  /**
   * Bumped on every change to the merged tool set (file, runtime or upstream),
   * so a cache keyed on tool names can check freshness in O(1).
   */
  get revision(): number { return this.revisionCount; }

  addFileTool(entry: RegistryEntry): void {
    this.revisionCount += 1;
    this.fileTools.set(entry.id, entry);
  }
  addRuntimeTool(entry: RegistryEntry): void {
    this.mutationCount += 1;
    this.revisionCount += 1;
    this.runtimeTools.set(entry.id, entry);
  }

  /** Swap the whole runtime set in one step (cross-replica resync): tools
   *  deleted on another replica disappear, readers never see a half-built map. */
  replaceRuntimeTools(entries: readonly RegistryEntry[]): void {
    this.mutationCount += 1;
    this.revisionCount += 1;
    this.runtimeTools = new Map(entries.map((e) => [e.id, e] as const));
  }

  /** Updates an existing runtime tool. Throws if not found or if it is file-defined. */
  updateRuntimeTool(id: string, entry: RegistryEntry): RegistryEntry {
    if (this.fileTools.has(id)) {
      throw new Error(`Tool '${id}' is file-defined and cannot be updated via API`);
    }
    if (!this.runtimeTools.has(id)) {
      throw new Error(`Tool '${id}' not found`);
    }
    this.mutationCount += 1;
    this.revisionCount += 1;
    this.runtimeTools.set(id, entry);
    return entry;
  }

  getTool(id: string): RegistryEntry | undefined {
    return this.runtimeTools.get(id) ?? this.fileTools.get(id) ?? this.upstreamTools.get(id);
  }

  getAllTools(): RegistryEntry[] {
    return [...new Map([...this.upstreamTools, ...this.fileTools, ...this.runtimeTools]).values()];
  }

  /** Returns false (and does NOT remove) if the tool is file-defined. */
  removeTool(id: string): boolean {
    if (this.fileTools.has(id)) return false;
    this.mutationCount += 1;
    this.revisionCount += 1;
    this.runtimeTools.delete(id);
    return true;
  }

  isFileDefined(id: string): boolean { return this.fileTools.has(id); }

  /** Replaces the tools of an MCP server by those it offers now. Returns the names that a configured tool has already. */
  replaceToolsForUpstream(config: ToolConfig, tools: McpToolDef[]): string[] {
    this.removeUpstreamTools(config.name);
    for (const mcpDef of tools) {
      this.upstreamTools.set(mcpDef.name, { id: mcpDef.name, driver: 'mcp_proxy', source: 'file', config, mcpDef });
    }
    return tools.map(({ name }) => name).filter((id) => this.fileTools.has(id) || this.runtimeTools.has(id));
  }

  /** Drop every proxied tool discovered from the named upstream. */
  removeUpstreamTools(upstreamName: string): void {
    this.revisionCount += 1;
    for (const [id, { config }] of [...this.upstreamTools]) {
      if (config.name === upstreamName) this.upstreamTools.delete(id);
    }
  }
}
