// ADR 0015 slice 1: BuiltinProfileAccess carries skillImport / skillLearn,
// derived from the profile flags AND the configured agent roots. No tool is
// registered by this slice; a probe built-in observes the access object.

import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildMcpServer } from '../../../src/services/mcp/adapters/express/server.js';
import {
  registerBuiltinTool,
  unregisterBuiltinTool,
  type BuiltinProfileAccess,
} from '../../../src/services/mcp/adapters/express/tools/builtin.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import { ProfileService, type AgentSkillAvailability } from '../../../src/services/profiles/base.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { unusedBroker } from '../../helpers/broker.js';

const PROBE = 'probe__access';

const profiles = new ProfileRegistry();
profiles.addRuntimeProfile('plain', { tools: ['noop__*'] });
profiles.addRuntimeProfile('importer', { tools: ['noop__*'], skill_import: true });
profiles.addRuntimeProfile('learner', { tools: ['noop__*'], skill_learn: true });
profiles.addRuntimeProfile('both', { tools: ['noop__*'], skill_import: true, skill_learn: true });

const BOTH_ROOTS: AgentSkillAvailability = { import: true, learn: true };

describe('ProfileService agent skill flags', () => {
  it('are false for every profile when no root is configured (fail closed)', () => {
    const service = new ProfileService(profiles, new ToolRegistry());
    expect(service.isSkillImportEnabled('both')).toBe(false);
    expect(service.isSkillLearnEnabled('both')).toBe(false);
  });

  it('follow the profile flag once the matching root is configured', () => {
    const service = new ProfileService(profiles, new ToolRegistry(), BOTH_ROOTS);
    expect(service.isSkillImportEnabled('importer')).toBe(true);
    expect(service.isSkillLearnEnabled('importer')).toBe(false);
    expect(service.isSkillLearnEnabled('learner')).toBe(true);
    expect(service.isSkillImportEnabled('learner')).toBe(false);
    expect(service.isSkillImportEnabled('plain')).toBe(false);
    expect(service.isSkillLearnEnabled('plain')).toBe(false);
  });

  it('need the root for that flag only', () => {
    const service = new ProfileService(profiles, new ToolRegistry(), { import: true, learn: false });
    expect(service.isSkillImportEnabled('both')).toBe(true);
    expect(service.isSkillLearnEnabled('both')).toBe(false);
  });

  it('are false for an unknown profile', () => {
    const service = new ProfileService(profiles, new ToolRegistry(), BOTH_ROOTS);
    expect(service.isSkillImportEnabled('ghost')).toBe(false);
    expect(service.isSkillLearnEnabled('ghost')).toBe(false);
  });
});

describe('BuiltinProfileAccess skillImport / skillLearn', () => {
  const seen: BuiltinProfileAccess[] = [];

  afterEach(() => {
    unregisterBuiltinTool(PROBE);
    seen.length = 0;
  });

  async function accessFor(profile: string, availability?: AgentSkillAvailability): Promise<BuiltinProfileAccess> {
    registerBuiltinTool({
      def: { name: PROBE, description: 'probe', inputSchema: { type: 'object' } },
      listPosition: 'tail',
      availableFor: (access) => {
        seen.push(access);
        return false;
      },
      call: async () => ({ content: [] }),
    });
    const service = new ProfileService(profiles, new ToolRegistry(), availability);
    const server = buildMcpServer(profile, service, new Map(), new ToolRegistry(), [], undefined, undefined, undefined, undefined, unusedBroker());
    const client = new Client({ name: 'access-probe', version: '1' });
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      await client.listTools();
    } finally {
      await client.close();
      await server.close();
    }
    const access = seen.at(-1);
    if (access === undefined) throw new Error('probe was not consulted');
    return access;
  }

  it('are false by default', async () => {
    const access = await accessFor('plain', BOTH_ROOTS);
    expect(access.skillImport).toBe(false);
    expect(access.skillLearn).toBe(false);
  });

  it('reflect the profile flags when the roots are configured', async () => {
    const access = await accessFor('both', BOTH_ROOTS);
    expect(access.skillImport).toBe(true);
    expect(access.skillLearn).toBe(true);
  });

  it('stay false when a flagged profile has no configured root', async () => {
    const access = await accessFor('both');
    expect(access.skillImport).toBe(false);
    expect(access.skillLearn).toBe(false);
  });

  it('registers no skill__import or skill__learn tool', async () => {
    const service = new ProfileService(profiles, new ToolRegistry(), BOTH_ROOTS);
    const server = buildMcpServer('both', service, new Map(), new ToolRegistry(), [], undefined, undefined, undefined, undefined, unusedBroker());
    const client = new Client({ name: 'no-tools', version: '1' });
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const names = (await client.listTools()).tools.map((tool) => tool.name);
      expect(names.filter((name) => name.startsWith('skill__'))).toEqual([]);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
