// The /mcp endpoint serves both protocol eras from one server definition:
// MCP 2026-07-28 ("modern", SDK v2 clients such as Claude Code >= 2.1.353,
// which only send skills/list on a modern connection) and 2025-11-25 and
// older ("legacy"). These tests drive real HTTP with the real SDK clients.

import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Client as ModernClient, StreamableHTTPClientTransport as ModernTransport } from '@modelcontextprotocol/client';
import { Client as LegacyClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as LegacyTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { currentCaller, type CallerIdentity } from '../../src/common/request/context.js';
import { createMcpExpressApp } from '../../src/services/mcp/adapters/express/server.js';
import { registerBuiltinTool, unregisterBuiltinTool } from '../../src/services/mcp/adapters/express/tools/builtin.js';
import { ProfileService } from '../../src/services/profiles/base.js';
import { ProfileRegistry } from '../../src/services/profiles/registry.js';
import { SkillRegistry } from '../../src/services/skills/registry.js';
import { ToolRegistry } from '../../src/services/tools/registry.js';
import { unusedBroker } from '../helpers/broker.js';
import { MutableSource, skillMd } from '../unit/skills/helpers/mutable-source.js';

const WHOAMI = 'test__whoami';
const WAIT = 'test__wait_for_abort';
const TOKEN = 'proto-test-token';
const SKILLS_EXT = 'io.modelcontextprotocol/skills';

let server: ReturnType<typeof createServer> | undefined;
const callers: (CallerIdentity | undefined)[] = [];
let aborted: Promise<void> = Promise.resolve();

afterEach(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server?.close((err) => (err ? reject(err) : resolve())));
  }
  server = undefined;
  callers.length = 0;
  unregisterBuiltinTool(WHOAMI);
  unregisterBuiltinTool(WAIT);
});

function registerProbeTools(): void {
  registerBuiltinTool({
    def: { name: WHOAMI, description: 'Echoes the caller.', inputSchema: { type: 'object' } },
    listPosition: 'tail',
    availableFor: () => true,
    call: async () => {
      callers.push(currentCaller());
      return { content: [{ type: 'text', text: currentCaller()?.profile ?? 'none' }] };
    },
  });
  let markAborted: () => void = () => undefined;
  aborted = new Promise<void>((resolve) => { markAborted = resolve; });
  registerBuiltinTool({
    def: { name: WAIT, description: 'Waits for the request to abort.', inputSchema: { type: 'object' } },
    listPosition: 'tail',
    availableFor: () => true,
    call: (_args, ctx) => new Promise((resolve) => {
      ctx.signal?.addEventListener('abort', () => {
        markAborted();
        resolve({ content: [{ type: 'text', text: 'aborted' }] });
      }, { once: true });
    }),
  });
}

async function start(): Promise<URL> {
  const tools = new ToolRegistry();
  const profiles = new ProfileRegistry();
  profiles.addFileProfile('team', { tools: ['test__*'], skills: ['**'] });
  const source = new MutableSource();
  source.put('ops/vault-help', { 'SKILL.md': skillMd('vault-help', 'Read secrets through vault.\n') });
  const skills = await SkillRegistry.create({ source });
  registerProbeTools();
  const app = createMcpExpressApp(new ProfileService(profiles, tools), tools, new Map(), [], {
    credentials: unusedBroker(),
    skills,
    lookupProfileByToken: (raw) => (raw === TOKEN ? { profile: 'team', id: 'tok-1', agent: 'probe' } : null),
  });
  server = createServer(app);
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  return new URL(`http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`);
}

const auth = { headers: { Authorization: `Bearer ${TOKEN}` } };
const listSkillsResult = z.object({ skills: z.array(z.object({ uri: z.string() }).passthrough()) }).passthrough();

async function modernClient(url: URL): Promise<ModernClient> {
  const client = new ModernClient({ name: 'modern', version: '1' }, { versionNegotiation: { mode: 'auto' } } as never);
  await client.connect(new ModernTransport(url, { requestInit: auth }));
  return client;
}

describe('POST /mcp, protocol 2026-07-28', () => {
  it('negotiates the modern era and advertises the skills extension', async () => {
    const client = await modernClient(await start());
    try {
      expect(client.getNegotiatedProtocolVersion()).toBe('2026-07-28');
      expect(client.getProtocolEra()).toBe('modern');
      expect(client.getServerCapabilities()?.extensions?.[SKILLS_EXT]).toBeDefined();
      expect(client.getInstructions()).toContain('skills__list');
    } finally {
      await client.close();
    }
  });

  it('serves skills/list, tools/list and tools/call on a modern connection', async () => {
    const client = await modernClient(await start());
    try {
      const skills = await client.request({ method: 'skills/list', params: {} } as never, listSkillsResult as never) as
        z.infer<typeof listSkillsResult>;
      expect(skills.skills.map((s) => s.uri).join(' ')).toContain('vault-help');
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name)).toContain(WHOAMI);
      const result = await client.callTool({ name: WHOAMI, arguments: {} });
      expect(result.content).toEqual([{ type: 'text', text: 'team' }]);
    } finally {
      await client.close();
    }
  });

  it('keeps the bearer caller identity inside the handler in both eras', async () => {
    const url = await start();
    const modern = await modernClient(url);
    await modern.callTool({ name: WHOAMI, arguments: {} });
    await modern.close();
    const legacy = new LegacyClient({ name: 'legacy', version: '1' });
    await legacy.connect(new LegacyTransport(url, { requestInit: auth }));
    await legacy.callTool({ name: WHOAMI, arguments: {} });
    await legacy.close();
    expect(callers).toHaveLength(2);
    for (const caller of callers) {
      expect(caller).toMatchObject({ profile: 'team', tokenId: 'tok-1', authenticated: true, agent: 'probe' });
    }
  });

  it('aborts the tool call signal when the client goes away', async () => {
    const client = await modernClient(await start());
    const controller = new AbortController();
    const call = client.callTool({ name: WAIT, arguments: {} }, { signal: controller.signal } as never);
    await new Promise((resolve) => setTimeout(resolve, 100));
    controller.abort();
    await expect(call).rejects.toBeDefined();
    await expect(Promise.race([
      aborted.then(() => 'aborted'),
      new Promise((resolve) => setTimeout(() => resolve('timeout'), 2000)),
    ])).resolves.toBe('aborted');
    await client.close();
  });

  it('still serves a legacy client on 2025-11-25 with the same skills capability', async () => {
    const legacy = new LegacyClient({ name: 'legacy', version: '1' });
    await legacy.connect(new LegacyTransport(await start(), { requestInit: auth }));
    try {
      expect(legacy.getServerCapabilities()?.extensions?.[SKILLS_EXT]).toBeDefined();
      const result = await legacy.callTool({ name: WHOAMI, arguments: {} });
      expect(result.content).toEqual([{ type: 'text', text: 'team' }]);
    } finally {
      await legacy.close();
    }
  });

  it('rejects a modern connection without a valid bearer', async () => {
    const url = await start();
    const client = new ModernClient({ name: 'modern', version: '1' }, { versionNegotiation: { mode: 'auto' } } as never);
    await expect(client.connect(new ModernTransport(url))).rejects.toBeDefined();
  });
});
