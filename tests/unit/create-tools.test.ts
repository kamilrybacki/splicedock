import { rmSync } from 'node:fs';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The installer reads SPLICEDOCK_BIN at import time and mkdirs it; keep it inside a tmp dir.
const binDir = vi.hoisted(() => {
  const dir = `${process.env['TMPDIR'] ?? '/tmp'}/create-tools-bin-${process.pid}`;
  process.env['SPLICEDOCK_BIN'] = dir;
  return dir;
});

import { setLogSink } from '../../src/common/logger.js';
import { parseConfig } from '../../src/config-file.js';
import type { CliPassthroughToolConfig, SplicedockConfig } from '../../src/config/types.js';
import { proxyConfigsOf, registerFileTools, resolveAvailablePassthroughs } from '../../src/create-tools.js';
import { ToolRegistry } from '../../src/services/tools/registry.js';
import { ToolService } from '../../src/services/tools/base.js';

const HEAD = `server:
  port: 8788
  admin_port: 8789
  admin_token_env: SPLICEDOCK_ADMIN_TOKEN
profiles: {}
`;

function toolsFrom(toolsYaml: string): SplicedockConfig['tools'] {
  return parseConfig(`${HEAD}tools:\n${toolsYaml}`, {}).tools;
}

const HTTP = `  - type: http
    name: ping
    namespace: svc
    description: ping the service
    method: GET
    url: http://127.0.0.1:1/ping
    params:
      - { name: q, in: query, required: true }
`;
const CLI = `  - type: cli
    name: say
    namespace: local
    description: say hello
    command: echo
`;
const PROXY = `  - type: mcp_proxy
    name: remote
    service_dns: remote.svc.cluster.local
`;
const passthrough = (name: string, command: string, extra = ''): string => `  - type: cli_passthrough
    name: ${name}
    description: ${name} passthrough
    command: ${command}
    env: []
    timeout_ms: 5000
${extra}`;

function passthroughOf(tools: SplicedockConfig['tools'], name: string): CliPassthroughToolConfig {
  const tool = tools.find(t => t.type === 'cli_passthrough' && t.name === name);
  if (!tool || tool.type !== 'cli_passthrough') throw new Error(`fixture ${name} missing`);
  return tool;
}

let logs: Array<Record<string, unknown>> = [];
const touched = ['CT_TOKEN', 'CT_SOURCE', 'CT_MISSING'];

beforeEach(() => {
  logs = [];
  setLogSink(line => { logs.push(JSON.parse(line) as Record<string, unknown>); });
});

afterEach(() => {
  setLogSink(() => {});
  for (const key of touched) delete process.env[key];
});

afterAll(() => {
  rmSync(binDir, { recursive: true, force: true });
});

describe('proxyConfigsOf', () => {
  it('keeps only mcp_proxy tools, in declaration order', () => {
    const tools = toolsFrom(HTTP + PROXY + CLI + passthrough('pt', 'sh'));
    const proxies = proxyConfigsOf(tools);
    expect(proxies.map(p => p.name)).toEqual(['remote']);
    expect(proxies.every(p => p.type === 'mcp_proxy')).toBe(true);
  });

  it('returns an empty list when nothing is proxied', () => {
    expect(proxyConfigsOf(toolsFrom(HTTP))).toEqual([]);
    expect(proxyConfigsOf([])).toEqual([]);
  });
});

describe('resolveAvailablePassthroughs', () => {
  it('returns an empty set and does no work when no passthrough is declared', async () => {
    const available = await resolveAvailablePassthroughs(toolsFrom(HTTP + CLI));
    expect(available.size).toBe(0);
    expect(logs.some(l => String(l['message']).startsWith('cli_passthrough'))).toBe(false);
  });

  it('marks a binary already on PATH as available and logs the summary', async () => {
    const available = await resolveAvailablePassthroughs(toolsFrom(passthrough('shell', 'sh')));
    expect([...available]).toEqual(['shell']);
    const summary = logs.find(l => l['message'] === 'cli_passthrough availability summary');
    expect(summary).toMatchObject({ total: 1, available: 1, failed: 0, available_tools: ['shell'] });
  });

  it('excludes a missing binary that has no install block, without throwing', async () => {
    const tools = toolsFrom(passthrough('shell', 'sh') + passthrough('ghost', 'ct-no-such-binary'));
    const available = await resolveAvailablePassthroughs(tools);
    expect([...available]).toEqual(['shell']);
    const summary = logs.find(l => l['message'] === 'cli_passthrough availability summary');
    expect(summary).toMatchObject({ total: 2, available: 1, failed: 1 });
    expect(logs.some(l => l['message'] === 'cli_passthrough unavailable' && l['tool'] === 'ghost')).toBe(true);
  });

  it('throws when a missing binary is declared install.required', async () => {
    const tools = toolsFrom(passthrough('ghost', 'ct-no-such-binary', `    install:
      script: "true"
      required: true
`));
    await expect(resolveAvailablePassthroughs(tools)).rejects.toThrow(
      'Required cli_passthrough install(s) failed: ghost',
    );
  });

  it('tolerates a failed optional install and keeps the other tools', async () => {
    const tools = toolsFrom(passthrough('shell', 'sh') + passthrough('ghost', 'ct-no-such-binary', `    install:
      script: "true"
`));
    const available = await resolveAvailablePassthroughs(tools);
    expect([...available]).toEqual(['shell']);
  });

  it('runs the install script and reports the tool available once the binary lands in SPLICEDOCK_BIN', async () => {
    const tools = toolsFrom(passthrough('fresh', 'ct-fresh-tool', `    install:
      script: 'printf "#!/bin/sh\\n" > "${binDir}/ct-fresh-tool" && chmod +x "${binDir}/ct-fresh-tool"'
`));
    const available = await resolveAvailablePassthroughs(tools);
    expect([...available]).toEqual(['fresh']);
    expect(logs.some(l => l['message'] === 'cli_passthrough installed' && l['tool'] === 'fresh')).toBe(true);
  });

  it('resolves env: references before installing, counting plain names as skipped', async () => {
    process.env['CT_SOURCE'] = 'secret-value';
    const tools = toolsFrom(`  - type: cli_passthrough
    name: shell
    description: shell passthrough
    command: sh
    env:
      - CT_PLAIN
      - { name: CT_TOKEN, from: "env:CT_SOURCE" }
    timeout_ms: 5000
`);
    await resolveAvailablePassthroughs(tools);
    expect(process.env['CT_TOKEN']).toBe('secret-value');
    const summary = logs.find(l => l['message'] === 'cli_passthrough env resolution summary');
    expect(summary).toMatchObject({ resolved: 1, failed: 0, skipped: 1 });
  });

  it('counts an unresolvable env reference as failed and clears any stale value', async () => {
    process.env['CT_TOKEN'] = 'stale';
    const tools = toolsFrom(`  - type: cli_passthrough
    name: shell
    description: shell passthrough
    command: sh
    env:
      - { name: CT_TOKEN, from: "env:CT_MISSING" }
    timeout_ms: 5000
`);
    const available = await resolveAvailablePassthroughs(tools);
    expect(process.env['CT_TOKEN']).toBeUndefined();
    expect(available.has('shell')).toBe(true);
    const summary = logs.find(l => l['message'] === 'cli_passthrough env resolution summary');
    expect(summary).toMatchObject({ resolved: 0, failed: 1 });
  });
});

describe('registerFileTools', () => {
  function setup(): { service: ToolService; registry: ToolRegistry } {
    const registry = new ToolRegistry();
    return { service: new ToolService(registry), registry };
  }

  it('registers http and cli tools as file-sourced entries under namespace__name', () => {
    const { service, registry } = setup();
    const tools = toolsFrom(HTTP + CLI);
    registerFileTools(tools, service, registry, new Set());
    expect(registry.getAllTools().map(e => e.id).sort()).toEqual(['local__say', 'svc__ping']);
    expect(registry.getTool('svc__ping')).toMatchObject({ driver: 'http', source: 'file' });
    expect(registry.getTool('local__say')).toMatchObject({ driver: 'cli', source: 'file' });
    expect(registry.isFileDefined('svc__ping')).toBe(true);
  });

  it('exposes http params through the generated tool definition', () => {
    const { service, registry } = setup();
    registerFileTools(toolsFrom(HTTP), service, registry, new Set());
    const def = registry.getTool('svc__ping')?.mcpDef;
    expect(def?.inputSchema).toMatchObject({ required: ['q'] });
  });

  it('registers an available passthrough as a __help/__run pair carrying its config', () => {
    const { service, registry } = setup();
    const tools = toolsFrom(passthrough('shell', 'sh'));
    registerFileTools(tools, service, registry, new Set(['shell']));
    expect(registry.getAllTools().map(e => e.id).sort()).toEqual(['shell__help', 'shell__run']);
    const run = registry.getTool('shell__run');
    expect(run).toMatchObject({ driver: 'cli_passthrough', source: 'file' });
    expect(run?.config).toBe(passthroughOf(tools, 'shell'));
  });

  it('skips a passthrough that is not available and warns with its name', () => {
    const { service, registry } = setup();
    registerFileTools(toolsFrom(passthrough('ghost', 'sh')), service, registry, new Set(['other']));
    expect(registry.getAllTools()).toEqual([]);
    const warn = logs.find(l => l['message'] === 'skipping cli_passthrough registration — binary not available');
    expect(warn).toMatchObject({ level: 'warn', tool: 'ghost' });
  });

  it('never registers mcp_proxy tools (they are discovered from upstreams)', () => {
    const { service, registry } = setup();
    registerFileTools(toolsFrom(PROXY), service, registry, new Set(['remote']));
    expect(registry.getAllTools()).toEqual([]);
  });

  it('registers a mixed config in one pass, keeping only the available passthroughs', () => {
    const { service, registry } = setup();
    const tools = toolsFrom(HTTP + passthrough('shell', 'sh') + passthrough('ghost', 'sh') + CLI + PROXY);
    registerFileTools(tools, service, registry, new Set(['shell']));
    expect(registry.getAllTools().map(e => e.id).sort())
      .toEqual(['local__say', 'shell__help', 'shell__run', 'svc__ping']);
  });

  it('registers nothing for an empty tool list', () => {
    const { service, registry } = setup();
    registerFileTools([], service, registry, new Set());
    expect(registry.getAllTools()).toEqual([]);
  });
});

