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
