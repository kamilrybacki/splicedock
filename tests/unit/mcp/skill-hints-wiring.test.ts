import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { buildMcpServer } from '../../../src/services/mcp/adapters/express/server.js';
import { unregisterBuiltinTool } from '../../../src/services/mcp/adapters/express/tools/builtin.js';
import {
  SKILLS_BUNDLE_TOOL,
  SKILLS_GET_TOOL,
  SKILLS_LIST_TOOL,
  SKILLS_READ_TOOL,
  registerSkillsBuiltinTools,
} from '../../../src/services/mcp/adapters/express/tools/skills-builtin.js';
import { skillsInstructions } from '../../../src/services/mcp/adapters/express/skills-instructions.js';
import { ProfileService } from '../../../src/services/profiles/base.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import { SkillRegistry } from '../../../src/services/skills/registry.js';
import { createDiscoveryHints } from '../../../src/services/skills/hints/wire.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { unusedBroker } from '../../helpers/broker.js';
import { MutableSource, skillMd } from '../skills/helpers/mutable-source.js';

const POINTER = 'Related skills: vault-help. Read one with skills__get before using this tool for that work.';

function tool(registry: ToolRegistry, id: string): void {
  registry.addFileTool({
    id,
    driver: 'mcp_proxy',
    source: 'file',
    config: { type: 'mcp_proxy', name: id.split('__')[0] ?? id, service_dns: 'x.default.svc.cluster.local', port: 8000, refresh_interval_ms: 600_000 },
    mcpDef: { name: id, description: `Does ${id}.`, inputSchema: { type: 'object' } },
  } as never);
}

const tools = new ToolRegistry();
tool(tools, 'vault__read');
tool(tools, 'gh__run');

const profiles = new ProfileRegistry();
profiles.addRuntimeProfile('with-skills', { tools: ['vault__*', 'gh__*'], skills: ['**'] });
profiles.addRuntimeProfile('no-skills', { tools: ['vault__*', 'gh__*'] });
const service = new ProfileService(profiles, tools);

afterEach(() => {
  for (const name of [SKILLS_LIST_TOOL, SKILLS_GET_TOOL, SKILLS_READ_TOOL, SKILLS_BUNDLE_TOOL]) unregisterBuiltinTool(name);
});

async function setup(enabled: boolean) {
  const source = new MutableSource();
  source.put('ops/vault-help', { 'SKILL.md': skillMd('vault-help', 'Use vault__read to fetch a secret.\n') });
  source.put('ops/unrelated', { 'SKILL.md': skillMd('unrelated') });
  const skills = await SkillRegistry.create({ source });
  registerSkillsBuiltinTools({ registry: skills });
  const hints = createDiscoveryHints({
    skills,
    toolNames: () => tools.getAllTools().map((e) => e.mcpDef.name),
    flags: { isEnabled: async () => enabled },
    upstreamNames: [],
  });
  await hints.index.settled();
  return { skills, hints };
}

async function connect(profile: string, skills: SkillRegistry, hints?: ReturnType<typeof createDiscoveryHints>) {
  const globs = service.getSkillsForProfile(profile) ?? [];
  const ranked = hints ? await hints.port.instructions(globs, ['vault__read', 'gh__run']) : undefined;
  const server: Server = buildMcpServer(
    profile, service, new Map(), tools, [], undefined, undefined, undefined, undefined,
    unusedBroker(), undefined, undefined, undefined, undefined, skills,
    undefined, undefined, undefined, undefined, undefined, undefined,
    ranked, hints?.port,
  );
  const client = new Client({ name: 'hints-wiring', version: '1' });
  const [s, c] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(s), client.connect(c)]);
  return {
    client,
    close: async () => { await client.close(); await server.close(); },
  };
}

async function listed(profile: string, skills: SkillRegistry, hints?: ReturnType<typeof createDiscoveryHints>) {
  const conn = await connect(profile, skills, hints);
  try {
    return { tools: (await conn.client.listTools()).tools, instructions: conn.client.getInstructions() };
  } finally {
    await conn.close();
  }
}

describe('skill discovery hints through the MCP server', () => {
  it('toggle off: tools/list and instructions equal the plain output', async () => {
    const { skills, hints } = await setup(false);
    const plain = await listed('with-skills', skills);
    const off = await listed('with-skills', skills, hints);
    expect(JSON.stringify(off.tools)).toBe(JSON.stringify(plain.tools));
    expect(off.instructions).toBe(plain.instructions);
    expect(off.instructions).toBe(skillsInstructions(skills, ['**']));
  });

  it('toggle on: appends the pointer to the linked tool only, and ranks the instructions', async () => {
    const { skills, hints } = await setup(true);
    const out = await listed('with-skills', skills, hints);
    const byName = new Map(out.tools.map((t) => [t.name, t]));
    expect(byName.get('vault__read')?.description).toBe(`Does vault__read.\n\n${POINTER}`);
    expect(byName.get('gh__run')?.description).toBe('Does gh__run.');
    expect(out.instructions).toContain('- vault-help: vault-help skill');
    expect(out.instructions).toContain('unrelated');
  });

  it('never mutates the registry tool definitions', async () => {
    const { skills, hints } = await setup(true);
    await listed('with-skills', skills, hints);
    expect(tools.getTool('vault__read')?.mcpDef.description).toBe('Does vault__read.');
  });

  it('a profile without skills gets no pointers', async () => {
    const { skills, hints } = await setup(true);
    const out = await listed('no-skills', skills, hints);
    for (const t of out.tools) expect(t.description ?? '').not.toContain('Related skills');
  });

  it('never leaks a skill description into a tool description', async () => {
    const { skills, hints } = await setup(true);
    const out = await listed('with-skills', skills, hints);
    for (const t of out.tools) expect(t.description ?? '').not.toContain('vault-help skill');
  });

  it('a port that yields nothing leaves tools/list unchanged', async () => {
    const { skills } = await setup(true);
    const plain = await listed('with-skills', skills);
    const empty = { port: { instructions: async () => undefined, pointers: async () => new Map() } } as never;
    const out = await listed('with-skills', skills, empty);
    expect(JSON.stringify(out.tools)).toBe(JSON.stringify(plain.tools));
  });

  it('a port whose pointers rejects leaves tools/list unchanged instead of failing it', async () => {
    const { skills } = await setup(true);
    const plain = await listed('with-skills', skills);
    const broken = { pointers: async () => { throw new Error('boom'); }, instructions: async () => { throw new Error('boom'); } };
    const server = buildMcpServer(
      'with-skills', service, new Map(), tools, [], undefined, undefined, undefined, undefined,
      unusedBroker(), undefined, undefined, undefined, undefined, skills,
      undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, broken,
    );
    const client = new Client({ name: 'hints-broken', version: '1' });
    const [s, c] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(s), client.connect(c)]);
    try {
      expect(JSON.stringify((await client.listTools()).tools)).toBe(JSON.stringify(plain.tools));
    } finally {
      await client.close();
      await server.close();
    }
  });
});
