import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { buildMcpServer, setApprovalWaitHandler } from '../../../src/services/mcp/adapters/express/server.js';
import { unregisterBuiltinTool } from '../../../src/services/mcp/adapters/express/tools/builtin.js';
import {
  SKILLS_BUNDLE_TOOL,
  SKILLS_GET_TOOL,
  SKILLS_LIST_TOOL,
  SKILLS_READ_TOOL,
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

async function withClient<T>(profile: string, run: (client: Client) => Promise<T>): Promise<T> {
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
    return await run(client);
  } finally {
    await client.close();
    await server.close();
  }
}

async function listedNames(profile: string): Promise<string[]> {
  return withClient(profile, async (client) => (await client.listTools()).tools.map((tool) => tool.name));
}

async function callText(profile: string, name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; text: string }> {
  return withClient(profile, async (client) => {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as ReadonlyArray<{ type: string; text?: string }>;
    return { isError: result.isError === true, text: content.map((c) => c.text ?? '').join('') };
  });
}

afterEach(() => {
  setApprovalWaitHandler(undefined);
  unregisterBuiltinTool(SKILLS_LIST_TOOL);
  unregisterBuiltinTool(SKILLS_GET_TOOL);
  unregisterBuiltinTool(SKILLS_READ_TOOL);
  unregisterBuiltinTool(SKILLS_BUNDLE_TOOL);
});

describe('skills builtin exposure follows the profile skills list', () => {
  it('lists skills__list and skills__get for a profile that has skills, without skills__* in tools', async () => {
    expect(await listedNames('with-skills')).toEqual(expect.arrayContaining([SKILLS_LIST_TOOL, SKILLS_GET_TOOL]));
  });

  it('lists skills__read and skills__bundle next to them, marked read-only', async () => {
    const names = await listedNames('with-skills');
    expect(names).toEqual(expect.arrayContaining([SKILLS_READ_TOOL, SKILLS_BUNDLE_TOOL]));
    const tools = await withClient('with-skills', async (client) => (await client.listTools()).tools);
    for (const name of [SKILLS_READ_TOOL, SKILLS_BUNDLE_TOOL]) {
      expect(tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint).toBe(true);
    }
  });

  it('hides them from a profile without a skills key', async () => {
    const names = await listedNames('no-skills');
    expect(names).not.toContain(SKILLS_LIST_TOOL);
    expect(names).not.toContain(SKILLS_GET_TOOL);
    expect(names).not.toContain(SKILLS_READ_TOOL);
    expect(names).not.toContain(SKILLS_BUNDLE_TOOL);
  });

  it('hides them from a profile with an empty skills list', async () => {
    expect(await listedNames('empty-skills')).not.toContain(SKILLS_LIST_TOOL);
  });

  it('still honours an explicit skills__* entry in tools', async () => {
    expect(await listedNames('explicit')).toEqual(expect.arrayContaining([SKILLS_LIST_TOOL, SKILLS_GET_TOOL]));
  });

  it('rejects a call to skills__get on a profile without skills', async () => {
    const result = await callText('no-skills', SKILLS_GET_TOOL, { id: 'x' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Tool 'skills__get' not found for profile 'no-skills'");
  });

  it.each([SKILLS_READ_TOOL, SKILLS_BUNDLE_TOOL])('rejects a call to %s on a profile without skills', async (name) => {
    const result = await callText('no-skills', name, { uri: 'skill://x/SKILL.md' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`Tool '${name}' not found for profile 'no-skills'`);
  });

  it('rejects a call to skills__list on a profile with an empty skills list', async () => {
    const result = await callText('empty-skills', SKILLS_LIST_TOOL);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Tool 'skills__list' not found for profile 'empty-skills'");
  });

  it('dispatches skills__list for a profile that has skills, without skills__* in tools', async () => {
    const result = await callText('with-skills', SKILLS_LIST_TOOL);
    expect(result.text).not.toContain('not found for profile');
  });

  it('keeps approvals__wait callable on a profile without skills or tools entry', async () => {
    setApprovalWaitHandler(async () => 'approved');
    const result = await callText('no-skills', 'approvals__wait', { id: 'a1', timeout_s: 0 });
    expect(result.isError).toBe(false);
    expect(result.text).toContain('approved');
  });
});
