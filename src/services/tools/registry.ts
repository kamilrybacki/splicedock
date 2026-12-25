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

/** Whether `name` begins with the name of a server or a namespace, and `__`. */
const belongsTo = (name: string, origin: string): boolean => name.startsWith(`${origin}__`);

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

  /**
   * One tool for each name in the configuration, as policies and the admin pages use these names. When a CLI
   * shares its name with something else, the CLI counts: `cli` rules fit nothing else.
   */
  byConfigName(): Map<string, RegistryEntry> {
    const byName = new Map<string, RegistryEntry>();
    for (const entry of this.getAllTools()) {
      if (byName.get(entry.config.name)?.driver !== 'cli_passthrough') byName.set(entry.config.name, entry);
    }
    return byName;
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

  /**
   * Replaces the tools of an MCP server by those it offers now, and returns the names that belong to another
   * entry. A configured tool keeps its name. And `up__db__x` is a tool of the server `up__db`, also when `up`
   * has a tool `db__x`, no matter which of them answers last. `servers` has the names of all MCP servers.
   */
  replaceToolsForUpstream(config: ToolConfig, tools: readonly McpToolDef[], servers: readonly string[] = []): string[] {
    this.dropUpstreamTools((id, server) => server === config.name || (belongsTo(id, config.name) && belongsTo(config.name, server)));
    const longer = servers.filter((server) => belongsTo(server, config.name));
    const taken: string[] = [];
    for (const mcpDef of tools) {
      const id = mcpDef.name;
      const foreign = longer.some((server) => belongsTo(id, server));
      if (!foreign) this.upstreamTools.set(id, { id, driver: 'mcp_proxy', source: 'file', config, mcpDef });
      if (foreign || this.fileTools.has(id) || this.runtimeTools.has(id)) taken.push(id);
    }
    return taken;
  }

  /** Drop every proxied tool discovered from the named upstream. */
  removeUpstreamTools(upstreamName: string): void {
    this.dropUpstreamTools((_id, server) => server === upstreamName);
  }

  private dropUpstreamTools(drops: (id: string, server: string) => boolean): void {
    this.revisionCount += 1;
    for (const [id, { config }] of [...this.upstreamTools]) {
      if (drops(id, config.name)) this.upstreamTools.delete(id);
    }
  }
}
