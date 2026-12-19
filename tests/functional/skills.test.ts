// Functional round-trip for Skills over MCP (SEP-2640 / ADR 0012).
//
// Unlike the unit tests that use a fake SkillSource, this drives the real
// filesystem adapter and registry the composition root wires: a temp skills
// directory goes through createFsSkillSource, SkillRegistry.create and the
// startup wiring, then an MCP client talks to buildMcpServer over the SDK's
// in-memory transport — the same handlers a live deployment serves.

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { buildSkillRegistry, installSkillsBuiltinTools } from '../../src/create-mcp.js';
import { buildMcpServer } from '../../src/services/mcp/adapters/express/server.js';
import { builtinTool, unregisterBuiltinTool } from '../../src/services/mcp/adapters/express/tools/builtin.js';
import {
  JSON_RPC_RESERVE_BYTES,
  SKILLS_BUNDLE_TOOL,
  SKILLS_GET_TOOL,
  SKILLS_LIST_TOOL,
  SKILLS_READ_TOOL,
  wireSize,
} from '../../src/services/mcp/adapters/express/tools/skills-builtin.js';
import { ProfileRegistry } from '../../src/services/profiles/registry.js';
import { ProfileService } from '../../src/services/profiles/base.js';
import { ToolRegistry } from '../../src/services/tools/registry.js';
import type { SkillRegistry } from '../../src/services/skills/base.js';
import type { SkillsConfig } from '../../src/config/types.js';
import { skillsConfigSchema } from '../../src/config/schema.js';
import { unusedBroker } from '../helpers/broker.js';
import { runWithCaller } from '../../src/common/request/context.js';

const DIGEST = /^sha256:[0-9a-f]{64}$/;

let root: string;

async function writeSkill(rel: string, name: string, files: Record<string, string>): Promise<void> {
  const dir = path.join(root, rel);
  await fs.mkdir(dir, { recursive: true });
  for (const [file, body] of Object.entries(files)) {
    const abs = path.join(dir, file);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, body);
  }
}

function config(overrides: z.input<typeof skillsConfigSchema> = {}): SkillsConfig {
  return skillsConfigSchema.parse({
    enabled: true,
    dirs: [root],
    maxFiles: 512,
    maxTotalBytes: 16_777_216,
    ttlMs: 300_000,
    import: {},
    learn: {},
    ...overrides,
  });
}

function profileService(): ProfileService {
  const profiles = new ProfileRegistry();
  profiles.addRuntimeProfile('full', { tools: ['noop__*'], skills: ['**'] });
  profiles.addRuntimeProfile('locked', { tools: ['noop__*'], skills: [] });
  return new ProfileService(profiles, new ToolRegistry());
}

function buildServer(profile: string, profiles: ProfileService, registry: SkillRegistry | undefined): Server {
  return buildMcpServer(
    profile,
    profiles,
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
  );
}

async function connect(server: Server): Promise<Client> {
  const client = new Client({ name: 'skills-functional', version: '1' });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

const skillEntrySchema = z.object({
  uri: z.string(),
  frontmatter: z.object({ name: z.string(), description: z.string() }),
  resources: z.array(z.object({ uri: z.string(), digest: z.string(), size: z.number() })),
});
const listSkillsResultSchema = z.object({
  resultType: z.literal('complete'),
  skills: z.array(skillEntrySchema),
  nextCursor: z.string().optional(),
  ttlMs: z.number(),
  cacheScope: z.string(),
});
const getSkillResultSchema = z.object({
  resultType: z.literal('complete'),
  skill: skillEntrySchema,
  ttlMs: z.number(),
  cacheScope: z.string(),
});

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'splicedock-skills-'));
});

afterEach(async () => {
  unregisterBuiltinTool(SKILLS_LIST_TOOL);
  unregisterBuiltinTool(SKILLS_GET_TOOL);
  unregisterBuiltinTool(SKILLS_READ_TOOL);
  unregisterBuiltinTool(SKILLS_BUNDLE_TOOL);
  await fs.rm(root, { recursive: true, force: true });
});

describe('skills over MCP from a real skills directory', () => {
  it('lists, gets and reads a skill through the real fs adapter and registry', async () => {
    await writeSkill('alpha', 'alpha', {
      'SKILL.md': '---\nname: alpha\ndescription: Alpha from disk\n---\n\n# alpha\nBody from disk.',
      'references/notes.md': 'notes from disk',
    });
    // An invalid skill is rejected at startup and never served.
    await writeSkill('broken', 'broken', {
      'SKILL.md': '---\nname: broken\n---\n\n# broken\n',
    });

    const registry = await buildSkillRegistry(config());
    if (!registry) throw new Error('skills registry not built');
    expect(registry.rejections.map((rejection) => rejection.path)).toContain('broken');

    const profiles = profileService();
    installSkillsBuiltinTools(registry, profiles);
    expect(builtinTool(SKILLS_LIST_TOOL)).toBeDefined();
    expect(builtinTool(SKILLS_GET_TOOL)).toBeDefined();

    const server = buildServer('full', profiles, registry);
    const client = await connect(server);
    try {
      const listed = await client.request({ method: 'skills/list', params: {} }, listSkillsResultSchema);
      expect(listed.resultType).toBe('complete');
      expect(listed.skills.map((skill) => skill.uri)).toEqual(['skill://alpha/SKILL.md']);
      expect(listed.skills[0]?.frontmatter).toMatchObject({ name: 'alpha', description: 'Alpha from disk' });

      const got = await client.request(
        { method: 'skills/get', params: { uri: 'skill://alpha/SKILL.md' } },
        getSkillResultSchema,
      );
      expect(got.skill.uri).toBe('skill://alpha/SKILL.md');
      expect(got.skill.resources.map((resource) => resource.uri)).toEqual([
        'skill://alpha/SKILL.md',
        'skill://alpha/references/notes.md',
      ]);
      for (const resource of got.skill.resources) {
        expect(resource.digest).toMatch(DIGEST);
        expect(resource.size).toBeGreaterThan(0);
      }

      const read = await client.readResource({ uri: 'skill://alpha/SKILL.md' });
      expect(read.contents[0]).toMatchObject({ uri: 'skill://alpha/SKILL.md', mimeType: 'text/markdown' });
      expect((read.contents[0] as { text: string }).text).toContain('Body from disk.');

      const supporting = await client.readResource({ uri: 'skill://alpha/references/notes.md' });
      expect((supporting.contents[0] as { text: string }).text).toBe('notes from disk');

      const resources = await client.listResources();
      expect(resources.resources.map((resource) => resource.uri)).toContain('skill://alpha/SKILL.md');

      // The builtin fallback tools serve the same bytes, losslessly, from the same registry.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over untyped tool JSON
      type Json = Record<string, any>;
      const callJson = async (name: string, args: Record<string, unknown>): Promise<Json> => {
        const result = await runWithCaller({ profile: 'full', tokenId: 'token', authenticated: true }, () =>
          client.callTool({ name, arguments: args }),
        );
        expect(result.isError ? JSON.stringify(result.content) : 'ok').toBe('ok');
        const content = result.content as ReadonlyArray<{ type: string; text?: string }>;
        return JSON.parse(content[0]?.text ?? 'null') as Json;
      };
      const bundle = await callJson(SKILLS_BUNDLE_TOOL, { uri: 'skill://alpha/SKILL.md' });
      expect(bundle.bundleDigest).toMatch(DIGEST);
      expect(bundle.files.map((file: { path: string }) => file.path)).toEqual(['SKILL.md', 'references/notes.md']);
      const notes = bundle.files.find((file: { path: string }) => file.path === 'references/notes.md');
      expect(Buffer.from(notes.content, 'base64').toString('utf8')).toBe('notes from disk');

      const single = await callJson(SKILLS_READ_TOOL, { uri: 'skill://alpha/references/notes.md' });
      expect(single).toMatchObject({ path: 'references/notes.md', digest: notes.digest, bundleDigest: bundle.bundleDigest });
      const doc = await callJson(SKILLS_GET_TOOL, { uri: 'skill://alpha/SKILL.md' });
      expect(doc.bundleDigest).toBe(bundle.bundleDigest);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('counts the real tool result: wireSize equals the serialized client result plus the reserve', async () => {
    await writeSkill('alpha', 'alpha', { 'SKILL.md': '---\nname: alpha\ndescription: Alpha\n---\nbody "quoted"\n' });

    const registry = await buildSkillRegistry(config());
    if (!registry) throw new Error('skills registry not built');
    const profiles = profileService();
    installSkillsBuiltinTools(registry, profiles);

    const server = buildServer('full', profiles, registry);
    const client = await connect(server);
    try {
      for (const [name, uri] of [
        [SKILLS_BUNDLE_TOOL, 'skill://alpha/SKILL.md'],
        [SKILLS_READ_TOOL, 'skill://alpha/SKILL.md'],
      ] as const) {
        const result = await runWithCaller({ profile: 'full', tokenId: 'token', authenticated: true }, () =>
          client.callTool({ name, arguments: { uri } }),
        );
        expect(result.isError).toBeFalsy();
        const text = (result.content as ReadonlyArray<{ text: string }>)[0]?.text ?? '';
        // Nothing but `content` rides on the result (no structuredContent mirror), so the
        // measured serialization is exactly what wireSize() models.
        expect(Object.keys(result)).toEqual(['content']);
        expect(Buffer.byteLength(JSON.stringify(result)) + JSON_RPC_RESERVE_BYTES).toBe(wireSize(text));
      }
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('applies the configured skills.maxResponseBytes to the fallback tools', async () => {
    await writeSkill('alpha', 'alpha', { 'SKILL.md': '---\nname: alpha\ndescription: Alpha\n---\nbody' });

    const registry = await buildSkillRegistry(config());
    if (!registry) throw new Error('skills registry not built');
    const profiles = profileService();
    installSkillsBuiltinTools(registry, profiles, 600);

    const server = buildServer('full', profiles, registry);
    const client = await connect(server);
    try {
      const result = await runWithCaller({ profile: 'full', tokenId: 'token', authenticated: true }, () =>
        client.callTool({ name: SKILLS_BUNDLE_TOOL, arguments: { uri: 'skill://alpha/SKILL.md' } }),
      );
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toMatch(/response too large.*limit 600/);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('serves nothing to a profile whose globs do not match', async () => {
    await writeSkill('alpha', 'alpha', { 'SKILL.md': '---\nname: alpha\ndescription: Alpha\n---\nbody' });

    const registry = await buildSkillRegistry(config());
    if (!registry) throw new Error('skills registry not built');
    const profiles = profileService();
    installSkillsBuiltinTools(registry, profiles);

    const server = buildServer('locked', profiles, registry);
    const client = await connect(server);
    try {
      const listed = await client.request({ method: 'skills/list', params: {} }, listSkillsResultSchema);
      expect(listed.skills).toEqual([]);
      expect((await client.listResources()).resources).toEqual([]);
      await expect(
        client.request({ method: 'skills/get', params: { uri: 'skill://alpha/SKILL.md' } }, getSkillResultSchema),
      ).rejects.toMatchObject({ code: -32602 });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('rejects path-traversal skill uris', async () => {
    await writeSkill('alpha', 'alpha', { 'SKILL.md': '---\nname: alpha\ndescription: Alpha\n---\nbody' });

    const registry = await buildSkillRegistry(config());
    if (!registry) throw new Error('skills registry not built');
    const profiles = profileService();
    installSkillsBuiltinTools(registry, profiles);

    const server = buildServer('full', profiles, registry);
    const client = await connect(server);
    try {
      const traversals = [
        'skill://alpha/../secret/SKILL.md',
        'skill://alpha/%2e%2e/secret/SKILL.md',
        'skill://../alpha/SKILL.md',
        'skill:///etc/passwd',
      ];
      for (const uri of traversals) {
        await expect(client.readResource({ uri })).rejects.toMatchObject({ code: -32602 });
        await expect(
          client.request({ method: 'skills/get', params: { uri } }, getSkillResultSchema),
        ).rejects.toMatchObject({ code: -32602 });
      }
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('names the visible skills in the initialize instructions, names only', async () => {
    await writeSkill('alpha', 'alpha', { 'SKILL.md': '---\nname: alpha\ndescription: Secret alpha description\n---\nbody' });
    await writeSkill('beta', 'beta', { 'SKILL.md': '---\nname: beta\ndescription: Beta\n---\nbody' });

    const registry = await buildSkillRegistry(config());
    if (!registry) throw new Error('skills registry not built');
    const profiles = profileService();
    installSkillsBuiltinTools(registry, profiles);

    const server = buildServer('full', profiles, registry);
    const client = await connect(server);
    try {
      const instructions = client.getInstructions();
      expect(instructions).toContain('alpha, beta');
      expect(instructions).toContain('skills__get');
      expect(instructions).not.toContain('Secret alpha description');
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('sends no instructions to a profile without matching skills', async () => {
    await writeSkill('alpha', 'alpha', { 'SKILL.md': '---\nname: alpha\ndescription: Alpha\n---\nbody' });

    const registry = await buildSkillRegistry(config());
    if (!registry) throw new Error('skills registry not built');
    const profiles = profileService();
    installSkillsBuiltinTools(registry, profiles);

    const server = buildServer('locked', profiles, registry);
    const client = await connect(server);
    try {
      expect(client.getInstructions()).toBeUndefined();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('registers no skills capability or tools when disabled', async () => {
    await writeSkill('alpha', 'alpha', { 'SKILL.md': '---\nname: alpha\ndescription: Alpha\n---\nbody' });

    const registry = await buildSkillRegistry(config({ enabled: false }));
    expect(registry).toBeUndefined();

    const profiles = profileService();
    installSkillsBuiltinTools(registry, profiles);
    expect(builtinTool(SKILLS_LIST_TOOL)).toBeUndefined();
    expect(builtinTool(SKILLS_GET_TOOL)).toBeUndefined();

    const server = buildServer('full', profiles, registry);
    const client = await connect(server);
    try {
      const capabilities = client.getServerCapabilities();
      expect(capabilities?.resources).toBeUndefined();
      expect(capabilities?.experimental).toBeUndefined();
      expect(capabilities?.extensions).toBeUndefined();
      expect(client.getInstructions()).toBeUndefined();
      await expect(client.listResources()).rejects.toMatchObject({ code: -32601 });
    } finally {
      await client.close();
      await server.close();
    }
  });
});
