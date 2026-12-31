// The express /mcp handler pre-resolves the ranked instructions for `initialize`
// and for `server/discover` (MCP 2026-07-28) only. These tests go through real HTTP so that hand-off is covered.

import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { Client as ModernClient, StreamableHTTPClientTransport as ModernTransport } from '@modelcontextprotocol/client';
import { createMcpExpressApp } from '../../../src/services/mcp/adapters/express/server.js';
import { skillsInstructions } from '../../../src/services/mcp/adapters/express/skills-instructions.js';
import { unregisterBuiltinTool } from '../../../src/services/mcp/adapters/express/tools/builtin.js';
import {
  SKILLS_BUNDLE_TOOL, SKILLS_GET_TOOL, SKILLS_LIST_TOOL, SKILLS_READ_TOOL, registerSkillsBuiltinTools,
} from '../../../src/services/mcp/adapters/express/tools/skills-builtin.js';
import { ProfileService } from '../../../src/services/profiles/base.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import type { CallGuard } from '../../../src/services/mcp-guard/call-guard.js';
import type { SkillHintsPort } from '../../../src/services/skills/hints/service.js';
import { createDiscoveryHints } from '../../../src/services/skills/hints/wire.js';
import { SkillRegistry } from '../../../src/services/skills/registry.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { unusedBroker } from '../../helpers/broker.js';
import { MutableSource, skillMd } from '../skills/helpers/mutable-source.js';

let server: ReturnType<typeof createServer> | undefined;

afterEach(async () => {
  if (server) await new Promise<void>((resolve, reject) => server?.close((err) => (err ? reject(err) : resolve())));
  server = undefined;
  for (const name of [SKILLS_LIST_TOOL, SKILLS_GET_TOOL, SKILLS_READ_TOOL, SKILLS_BUNDLE_TOOL]) unregisterBuiltinTool(name);
});

async function rpc(port: number, method: string, params: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`http://127.0.0.1:${port}/mcp?profile=default`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const text = await res.text();
  const data = text.split('\n').find((l) => l.startsWith('data:'))?.slice(5) ?? text;
  return (JSON.parse(data) as { result: Record<string, unknown> }).result;
}

const INIT = { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } };

async function start(enabled: boolean, withHints: boolean | SkillHintsPort = true, callGuard?: CallGuard) {
  const tools = new ToolRegistry();
  tools.addFileTool({
    id: 'vault__read', driver: 'mcp_proxy', source: 'file',
    config: { type: 'mcp_proxy', name: 'vault', service_dns: 'x.default.svc.cluster.local', port: 8000, refresh_interval_ms: 600_000 },
    mcpDef: { name: 'vault__read', description: 'Reads.', inputSchema: { type: 'object' } },
  } as never);
  tools.addFileTool({
    id: 'gh__run', driver: 'mcp_proxy', source: 'file',
    config: { type: 'mcp_proxy', name: 'gh', service_dns: 'y.default.svc.cluster.local', port: 8000, refresh_interval_ms: 600_000 },
    mcpDef: { name: 'gh__run', description: 'Runs.', inputSchema: { type: 'object' } },
  } as never);
  const profiles = new ProfileRegistry();
  profiles.addFileProfile('default', { tools: ['vault__*', 'gh__*'], skills: ['**'] });
  const source = new MutableSource();
  source.put('ops/vault-help', { 'SKILL.md': skillMd('vault-help', 'Use vault__read.\n') });
  const skills = await SkillRegistry.create({ source });
  registerSkillsBuiltinTools({ registry: skills });
  const hints = createDiscoveryHints({
    skills, toolNames: () => ['vault__read'], flags: { isEnabled: async () => enabled },
  });
  await hints.index.settled();
  const app = createMcpExpressApp(new ProfileService(profiles, tools), tools, new Map(), [], {
    credentials: unusedBroker(), requireProfileToken: false, skills,
    ...(callGuard ? { callGuard } : {}),
    ...(withHints === false ? {} : { skillHints: withHints === true ? hints.port : withHints }),
  });
  server = createServer(app);
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as { port: number }).port, skills };
}

describe('POST /mcp with discovery hints', () => {
  it('toggle on: initialize carries the ranked block and tools/list the pointer', async () => {
    const { port } = await start(true);
    const init = await rpc(port, 'initialize', INIT);
    expect(String(init.instructions)).toContain('- vault-help: vault-help skill');
    const list = await rpc(port, 'tools/list', {});
    const desc = (list.tools as { name: string; description: string }[]).find((t) => t.name === 'vault__read')?.description;
    expect(desc).toContain('Related skills: vault-help.');
  });

  it('toggle on: a 2026-07-28 client gets the ranked block from server/discover', async () => {
    const { port } = await start(true);
    const client = new ModernClient({ name: 'modern', version: '1' }, { versionNegotiation: { mode: 'auto' } } as never);
    await client.connect(new ModernTransport(new URL(`http://127.0.0.1:${port}/mcp?profile=default`)));
    try {
      expect(client.getNegotiatedProtocolVersion()).toBe('2026-07-28');
      expect(String(client.getInstructions())).toContain('- vault-help: vault-help skill');
    } finally {
      await client.close();
    }
  });

  it('toggle off: initialize is exactly the plain skills line', async () => {
    const { port, skills } = await start(false);
    const init = await rpc(port, 'initialize', INIT);
    expect(init.instructions).toBe(skillsInstructions(skills, ['**']));
    const list = await rpc(port, 'tools/list', {});
    expect(JSON.stringify(list)).not.toContain('Related skills');
  });

  it('a throwing hints port falls back to the plain list and unchanged tools', async () => {
    const broken: SkillHintsPort = {
      instructions: async () => { throw new Error('boom'); },
      pointers: async () => { throw new Error('boom'); },
    };
    const { port, skills } = await start(true, broken);
    const init = await rpc(port, 'initialize', INIT);
    expect(init.instructions).toBe(skillsInstructions(skills, ['**']));
    const list = await rpc(port, 'tools/list', {});
    expect(JSON.stringify(list)).not.toContain('Related skills');
  });

  it('initialize and tools/list hint only the tools the MCP Guard admits', async () => {
    const seen: { instructions?: readonly string[]; pointers?: readonly string[] } = {};
    const spy: SkillHintsPort = {
      instructions: async (_globs, tools) => { seen.instructions = [...tools]; return 'ranked'; },
      pointers: async (_globs, tools) => { seen.pointers = [...tools]; return new Map(); },
    };
    const guard: CallGuard = {
      checkCall: async () => ({ allowed: true }),
      previewCall: async () => ({ allowed: true }),
      checkResult: async result => ({ ok: true, result, masked: 0 }),
      sendsPlaceholder: async () => false,
      isAdmitted: async (key) => key === 'mcp_proxy:gh',
      releaseDenial: async (key) => (key === 'mcp_proxy:gh' ? null : 'not-admitted'),
      recordSensitiveRead: async () => true,
    };
    const { port } = await start(true, spy, guard);
    const init = await rpc(port, 'initialize', INIT);
    expect(String(init.instructions)).toContain('ranked');
    expect(seen.instructions).toEqual(['gh__run']);
    const list = await rpc(port, 'tools/list', {});
    expect((list.tools as { name: string }[]).map((t) => t.name)).not.toContain('vault__read');
    expect(seen.pointers).toEqual(['gh__run']);
  });

  it('no skillHints option: the plain output, as before', async () => {
    const { port, skills } = await start(true, false);
    const init = await rpc(port, 'initialize', INIT);
    expect(init.instructions).toBe(skillsInstructions(skills, ['**']));
  });
});
