import { describe, it, expect, beforeEach } from 'vitest';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import type { RegistryEntry } from '../../../src/services/tools/registry.js';

function makeEntry(id: string, source: 'file' | 'runtime' = 'file'): RegistryEntry {
  return {
    id,
    driver: 'http',
    source,
    config: { type: 'http', name: id, namespace: 'test', description: 'desc', method: 'GET', url: 'http://example.com', params: [], auth: { type: 'none' } },
    mcpDef: { name: id, inputSchema: { type: 'object' } },
  };
}

describe('ToolRegistry', () => {
  let registry: ToolRegistry;

  beforeEach(() => { registry = new ToolRegistry(); });

  it('adds and retrieves a file tool', () => {
    const entry = makeEntry('tool-a', 'file');
    registry.addFileTool(entry);
    expect(registry.getTool('tool-a')).toBe(entry);
  });

  it('adds and retrieves a runtime tool', () => {
    const entry = makeEntry('tool-b', 'runtime');
    registry.addRuntimeTool(entry);
    expect(registry.getTool('tool-b')).toBe(entry);
  });

  it('getAllTools returns both file and runtime tools', () => {
    registry.addFileTool(makeEntry('file-tool'));
    registry.addRuntimeTool(makeEntry('runtime-tool', 'runtime'));
    const all = registry.getAllTools();
    expect(all).toHaveLength(2);
    expect(all.map(e => e.id)).toContain('file-tool');
    expect(all.map(e => e.id)).toContain('runtime-tool');
  });

  it('runtime tool overrides file tool on same id', () => {
    const fileTool = makeEntry('shared-id', 'file');
    const runtimeTool = makeEntry('shared-id', 'runtime');
    registry.addFileTool(fileTool);
    registry.addRuntimeTool(runtimeTool);
    expect(registry.getTool('shared-id')).toBe(runtimeTool);
    expect(registry.getAllTools()).toHaveLength(1);
    expect(registry.getAllTools()[0]).toBe(runtimeTool);
  });

  it('removeTool removes a runtime tool and returns true', () => {
    registry.addRuntimeTool(makeEntry('rt', 'runtime'));
    expect(registry.removeTool('rt')).toBe(true);
    expect(registry.getTool('rt')).toBeUndefined();
  });

  it('removeTool returns false for a file-defined tool and does not remove it', () => {
    registry.addFileTool(makeEntry('ft', 'file'));
    expect(registry.removeTool('ft')).toBe(false);
    expect(registry.getTool('ft')).toBeDefined();
  });

  it('isFileDefined returns true for file tool, false for runtime-only', () => {
    registry.addFileTool(makeEntry('ft'));
    registry.addRuntimeTool(makeEntry('rt', 'runtime'));
    expect(registry.isFileDefined('ft')).toBe(true);
    expect(registry.isFileDefined('rt')).toBe(false);
    expect(registry.isFileDefined('nonexistent')).toBe(false);
  });
});

describe('byConfigName', () => {
  const entry = (id: string, driver: RegistryEntry['driver'], name: string): RegistryEntry =>
    ({ id, driver, source: 'file', config: { type: driver, name } as RegistryEntry['config'], mcpDef: { name: id, inputSchema: { type: 'object' } } });

  it('has one entry for a server or a CLI, however many tools it offers', () => {
    const registry = new ToolRegistry();
    for (const id of ['gh__help', 'gh__run']) registry.addFileTool(entry(id, 'cli_passthrough', 'gh'));
    registry.replaceToolsForUpstream({ type: 'mcp_proxy', name: 'wiki' } as RegistryEntry['config'],
      ['wiki__a', 'wiki__b'].map((name) => ({ name, inputSchema: { type: 'object' as const } })));
    expect([...registry.byConfigName()].map(([name, { driver }]) => [name, driver])).toEqual([['wiki', 'mcp_proxy'], ['gh', 'cli_passthrough']]);
  });

  it('finds the CLI when something else has the same name', () => {
    for (const later of [false, true]) {
      const registry = new ToolRegistry();
      const add = [() => registry.addFileTool(entry('gh__run', 'cli_passthrough', 'gh')), () => registry.addFileTool(entry('git__gh', 'http', 'gh'))];
      for (const step of later ? add.reverse() : add) step();
      registry.replaceToolsForUpstream({ type: 'mcp_proxy', name: 'gh' } as RegistryEntry['config'], [{ name: 'gh__search', inputSchema: { type: 'object' } }]);
      expect(registry.byConfigName().get('gh')?.id).toBe('gh__run');
      expect(registry.byConfigName().get('unknown')).toBeUndefined();
    }
  });
});

describe('tools of MCP servers', () => {
  const server = (name: string) => ({ type: 'mcp_proxy', name }) as RegistryEntry['config'];
  const offers = (...names: string[]) => names.map((name) => ({ name, inputSchema: { type: 'object' as const } }));
  const drivers = (registry: ToolRegistry) => Object.fromEntries(registry.getAllTools().map(({ id, driver }) => [id, driver]));

  it.each([
    ['in the file', (registry: ToolRegistry) => { registry.addFileTool(makeEntry('up__x')); }],
    ['at runtime', (registry: ToolRegistry) => { registry.addRuntimeTool(makeEntry('up__x', 'runtime')); }],
  ])('do not take the name of a tool that is configured %s, whichever comes first', (_where, configure) => {
    for (const steps of [['configure', 'refresh'], ['refresh', 'configure'], ['configure', 'refresh', 'refresh', 'drop']]) {
      const registry = new ToolRegistry();
      for (const step of steps) {
        if (step === 'configure') configure(registry);
        else if (step === 'refresh') registry.replaceToolsForUpstream(server('up'), offers('up__x', 'up__y'));
        else registry.replaceToolsForUpstream(server('up'), offers('up__y'));
      }
      expect(registry.getTool('up__x')?.driver, steps.join()).toBe('http');
      expect(drivers(registry)).toEqual({ up__x: 'http', up__y: 'mcp_proxy' });
    }
  });

  it('are told apart from it, and come back when it is removed', () => {
    const registry = new ToolRegistry();
    registry.addRuntimeTool(makeEntry('up__x', 'runtime'));
    expect(registry.replaceToolsForUpstream(server('up'), offers('up__x', 'up__y'))).toEqual(['up__x']);
    expect(registry.isFileDefined('up__x')).toBe(false);
    expect(registry.removeTool('up__x')).toBe(true);
    expect(registry.getTool('up__x')?.driver).toBe('mcp_proxy');
  });

  it.each([
    ['the server with the longer name answers last', ['up', 'up__db']],
    ['the server with the longer name answers first', ['up__db', 'up']],
    ['both answer twice', ['up', 'up__db', 'up', 'up__db']],
  ])('belong to the server with the longest fitting name when %s', (_when, order) => {
    const registry = new ToolRegistry();
    const servers = ['up', 'up__db', 'other'];
    const offered: Record<string, string[]> = { up: ['up__db__x', 'up__y', 'up__dbs'], up__db: ['up__db__x', 'up__db__z'] };
    for (const name of order) {
      expect(registry.replaceToolsForUpstream(server(name), offers(...offered[name]!), servers)).toEqual(name === 'up' ? ['up__db__x'] : []);
    }
    expect(Object.fromEntries(registry.getAllTools().map(({ id, config }) => [id, config.name])))
      .toEqual({ up__db__x: 'up__db', up__db__z: 'up__db', up__y: 'up', up__dbs: 'up' });
  });

  it('do not hide the tools of a server that has not answered yet', () => {
    const registry = new ToolRegistry();
    expect(registry.replaceToolsForUpstream(server('up'), offers('up__db__x', 'up__y'), ['up', 'up__db'])).toEqual(['up__db__x']);
    expect(Object.keys(drivers(registry))).toEqual(['up__y']);
  });

  it('give way when a server with a longer name is added', () => {
    const registry = new ToolRegistry();
    registry.replaceToolsForUpstream(server('up'), offers('up__db__x', 'up__y'), ['up']);
    registry.replaceToolsForUpstream(server('up__db'), offers('up__db__z'), ['up', 'up__db']);
    expect(Object.keys(drivers(registry)).sort()).toEqual(['up__db__z', 'up__y']);
  });

  it('are replaced and removed for the named server only', () => {
    const registry = new ToolRegistry();
    registry.replaceToolsForUpstream(server('up__db'), offers('up__db__x'));
    registry.replaceToolsForUpstream(server('up'), offers('up__y'));
    registry.replaceToolsForUpstream(server('up'), offers('up__z'));
    expect(Object.keys(drivers(registry)).sort()).toEqual(['up__db__x', 'up__z']);
    registry.removeUpstreamTools('up');
    expect(Object.keys(drivers(registry))).toEqual(['up__db__x']);
  });
});
