import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { buildMcpServer } from '../../../src/services/mcp/adapters/express/server.js';
import { unregisterBuiltinTool } from '../../../src/services/mcp/adapters/express/tools/builtin.js';
import {
  SKILLS_GET_TOOL,
  SKILLS_LIST_TOOL,
  registerSkillsBuiltinTools,
} from '../../../src/services/mcp/adapters/express/tools/skills-builtin.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import { ProfileService } from '../../../src/services/profiles/base.js';
import { SkillRegistry, type SkillSource, type SkillSourceEntry } from '../../../src/services/skills/base.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { unusedBroker } from '../../helpers/broker.js';

class EmptySource implements SkillSource {
  async scan(): Promise<readonly SkillSourceEntry[]> {
    return [];
  }
  async readFile(): Promise<Uint8Array> {
    throw new Error('ENOENT');
  }
  async listDir(): Promise<never[]> {
    return [];
  }
}

const profiles = new ProfileRegistry();
profiles.addRuntimeProfile('with-skills', { tools: ['noop__*'], skills: ['**'] });
profiles.addRuntimeProfile('no-skills', { tools: ['noop__*'] });
profiles.addRuntimeProfile('empty-skills', { tools: ['noop__*'], skills: [] });
profiles.addRuntimeProfile('explicit', { tools: ['noop__*', 'skills__*'] });
const service = new ProfileService(profiles, new ToolRegistry());

async function listedNames(profile: string): Promise<string[]> {
  const registry = await SkillRegistry.create({ source: new EmptySource() });
  registerSkillsBuiltinTools({ registry });
  const server: Server = buildMcpServer(
    profile, service, new Map(), new ToolRegistry(), [], undefined, undefined, undefined, undefined,
    unusedBroker(), undefined, undefined, undefined, undefined, registry,
  );
  const client = new Client({ name: 'exposure-test', version: '1' });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    return (await client.listTools()).tools.map((tool) => tool.name);
  } finally {
    await client.close();
    await server.close();
  }
}

afterEach(() => {
  unregisterBuiltinTool(SKILLS_LIST_TOOL);
  unregisterBuiltinTool(SKILLS_GET_TOOL);
});

describe('skills builtin exposure follows the profile skills list', () => {
  it('lists skills__list and skills__get for a profile that has skills, without skills__* in tools', async () => {
    expect(await listedNames('with-skills')).toEqual(expect.arrayContaining([SKILLS_LIST_TOOL, SKILLS_GET_TOOL]));
  });

  it('hides them from a profile without a skills key', async () => {
    const names = await listedNames('no-skills');
    expect(names).not.toContain(SKILLS_LIST_TOOL);
    expect(names).not.toContain(SKILLS_GET_TOOL);
  });

  it('hides them from a profile with an empty skills list', async () => {
    expect(await listedNames('empty-skills')).not.toContain(SKILLS_LIST_TOOL);
  });

  it('still honours an explicit skills__* entry in tools', async () => {
    expect(await listedNames('explicit')).toEqual(expect.arrayContaining([SKILLS_LIST_TOOL, SKILLS_GET_TOOL]));
  });
});
