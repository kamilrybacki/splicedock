import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { buildMcpServer } from '../../../src/services/mcp/adapters/express/server.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import { ProfileService } from '../../../src/services/profiles/base.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import {
  SkillRegistry,
  type SkillSource,
  type SkillSourceDirEntry,
  type SkillSourceEntry,
} from '../../../src/services/skills/base.js';
import type { SkillReadEvent } from '../../../src/services/skills/usage.js';
import { unusedBroker } from '../../helpers/broker.js';

const enc = (value: string): Uint8Array => new TextEncoder().encode(value);
const sha = (value: Uint8Array): string => `sha256:${createHash('sha256').update(value).digest('hex')}`;

class FakeSource implements SkillSource {
  readonly files = new Map<string, Uint8Array>();
  readonly entries: SkillSourceEntry[] = [];

  async scan(): Promise<readonly SkillSourceEntry[]> {
    return this.entries;
  }

  async readFile(skillPath: string, filePath: string): Promise<Uint8Array> {
    const data = this.files.get(`${skillPath}\0${filePath}`);
    if (!data) throw new Error(`ENOENT: ${skillPath}/${filePath}`);
    return data;
  }

  async listDir(): Promise<readonly SkillSourceDirEntry[]> {
    return [];
  }
}

function seededSource(): FakeSource {
  const source = new FakeSource();
  const files: Record<string, string> = {
    'SKILL.md': '---\nname: refunds\ndescription: Refund policy\n---\nRefunds body',
    'templates/invoice.md': 'invoice template',
  };
  source.entries.push({
    path: 'acme/refunds',
    frontmatter: { name: 'refunds', description: 'Refund policy' },
    files: Object.entries(files).map(([path, body]) => ({
      path,
      digest: sha(enc(body)),
      size: enc(body).byteLength,
    })),
  });
  for (const [path, body] of Object.entries(files)) source.files.set(`acme/refunds\0${path}`, enc(body));
  return source;
}

function buildServer(registry: SkillRegistry, events: SkillReadEvent[]): Server {
  const profiles = new ProfileRegistry();
  profiles.addRuntimeProfile('client', { tools: ['noop__*'], skills: ['**'] });
  return buildMcpServer(
    'client',
    new ProfileService(profiles, new ToolRegistry()),
    new Map(),
    new ToolRegistry(),
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    unusedBroker(),
    undefined,
    undefined,
    undefined,
    undefined,
    registry,
    { record: (event) => events.push(event) },
  );
}

async function connect(server: Server): Promise<Client> {
  const client = new Client({ name: 'skills-usage-test', version: '1' });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

describe('MCP skills: usage recording', () => {
  it('records a SKILL.md read with the registry path and the profile', async () => {
    const events: SkillReadEvent[] = [];
    const registry = await SkillRegistry.create({ source: seededSource() });
    const server = buildServer(registry, events);
    const client = await connect(server);
    try {
      await client.readResource({ uri: 'skill://acme/refunds/SKILL.md' });
      expect(events).toEqual([{ skill: 'acme/refunds', profile: 'client', outcome: 'ok' }]);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('does not count supporting files, listings or skills/get', async () => {
    const events: SkillReadEvent[] = [];
    const registry = await SkillRegistry.create({ source: seededSource() });
    const server = buildServer(registry, events);
    const client = await connect(server);
    try {
      await client.readResource({ uri: 'skill://acme/refunds/templates/invoice.md' });
      await client.listResources();
      expect(events).toEqual([]);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('records an unknown URI as not_found without a skill', async () => {
    const events: SkillReadEvent[] = [];
    const registry = await SkillRegistry.create({ source: seededSource() });
    const server = buildServer(registry, events);
    const client = await connect(server);
    try {
      await expect(client.readResource({ uri: 'skill://nope/SKILL.md' })).rejects.toMatchObject({ code: -32602 });
      expect(events).toEqual([{ skill: undefined, profile: 'client', outcome: 'not_found' }]);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('keeps serving when the sink throws', async () => {
    const registry = await SkillRegistry.create({ source: seededSource() });
    const profiles = new ProfileRegistry();
    profiles.addRuntimeProfile('client', { tools: ['noop__*'], skills: ['**'] });
    const server = buildMcpServer(
      'client',
      new ProfileService(profiles, new ToolRegistry()),
      new Map(),
      new ToolRegistry(),
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      unusedBroker(),
      undefined,
      undefined,
      undefined,
      undefined,
      registry,
      { record: () => { throw new Error('boom'); } },
    );
    const client = await connect(server);
    try {
      const read = await client.readResource({ uri: 'skill://acme/refunds/SKILL.md' });
      expect(read.contents).toHaveLength(1);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
