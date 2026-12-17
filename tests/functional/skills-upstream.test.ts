// Functional wiring for upstream skills over MCP (ADR 0012 follow-up).
//
// buildSkillRegistry is the composition-root assembler: it combines the
// filesystem catalog with one namespaced source per opted-in upstream. These
// tests use an in-process fake UpstreamSkillClient (no network), so they pin the
// prefix scheme, per-profile glob matching, failure isolation and the rejection
// surface the admin status reads.

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildSkillRegistry, type SkillUpstream } from '../../src/create-mcp.js';
import type {
  UpstreamSkillClient,
  UpstreamSkillSummary,
} from '../../src/contracts/outbound/upstreams/skills.js';
import type { z } from 'zod';
import type { SkillsConfig } from '../../src/config/types.js';
import { skillsConfigSchema } from '../../src/config/schema.js';

const enc = (value: string): Uint8Array => new TextEncoder().encode(value);
const dec = (value: Uint8Array): string => new TextDecoder().decode(value);

function uri(skillPath: string, file = 'SKILL.md'): string {
  return `skill://${skillPath}/${file}`;
}

class FakeUpstream implements UpstreamSkillClient {
  summaries: UpstreamSkillSummary[] = [];
  files = new Map<string, Uint8Array>();
  listError: Error | undefined;

  supportsSkills(): boolean {
    return true;
  }

  async listSkills(): Promise<readonly UpstreamSkillSummary[]> {
    if (this.listError) throw this.listError;
    return this.summaries;
  }

  async readSkillFile(resourceUri: string): Promise<Uint8Array> {
    const bytes = this.files.get(resourceUri);
    if (!bytes) throw new Error(`missing ${resourceUri}`);
    return bytes;
  }

  addSkill(skillPath: string, files: Record<string, string>): void {
    this.summaries.push({
      uri: uri(skillPath),
      resources: Object.keys(files).map((file) => ({ uri: uri(skillPath, file) })),
    });
    for (const [file, body] of Object.entries(files)) {
      this.files.set(uri(skillPath, file), enc(body));
    }
  }
}

function skillMd(name: string): string {
  return `---\nname: ${name}\ndescription: ${name} from upstream\n---\n\n# ${name}\nBody from upstream.`;
}

let root: string;

function config(overrides: z.input<typeof skillsConfigSchema> = {}): SkillsConfig {
  return skillsConfigSchema.parse({
    enabled: true,
    dirs: [root],
    maxFiles: 512,
    maxTotalBytes: 16_777_216,
    ttlMs: 300_000,
    upstreams: false,
    import: {},
    learn: {},
    ...overrides,
  });
}

async function writeLocalSkill(rel: string, name: string): Promise<void> {
  const dir = path.join(root, rel);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} local\n---\nbody`);
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'splicedock-skills-upstream-'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('buildSkillRegistry: upstream composition', () => {
  it('serves an upstream skill under skill://<upstream>/<path>/SKILL.md and reads it', async () => {
    const upstream = new FakeUpstream();
    upstream.addSkill('acme/refunds', {
      'SKILL.md': skillMd('refunds'),
      'references/policy.md': 'refund policy',
    });

    const registry = await buildSkillRegistry(config({ upstreams: true }), [
      { name: 'alpha', client: upstream },
    ]);
    if (!registry) throw new Error('skills registry not built');

    expect(registry.list(['**']).skills.map((skill) => skill.uri)).toEqual([
      'skill://alpha/acme/refunds/SKILL.md',
    ]);

    const skillMdData = await registry.readFile('skill://alpha/acme/refunds/SKILL.md', 'SKILL.md', ['**']);
    expect(dec(skillMdData.bytes)).toContain('Body from upstream.');
    expect(skillMdData.mimeType).toBe('text/markdown');

    const supporting = await registry.readFile(
      'skill://alpha/acme/refunds/SKILL.md',
      'references/policy.md',
      ['**'],
    );
    expect(dec(supporting.bytes)).toBe('refund policy');
  });

  it('matches profile globs against the prefixed upstream path', async () => {
    const upstream = new FakeUpstream();
    upstream.addSkill('acme/refunds', { 'SKILL.md': skillMd('refunds') });
    await writeLocalSkill('team/local', 'local');

    const registry = await buildSkillRegistry(config({ upstreams: true }), [
      { name: 'alpha', client: upstream },
    ]);
    if (!registry) throw new Error('skills registry not built');

    expect(registry.list(['alpha/**']).skills.map((skill) => skill.uri)).toEqual([
      'skill://alpha/acme/refunds/SKILL.md',
    ]);
    expect(registry.list(['team/**']).skills.map((skill) => skill.uri)).toEqual(['skill://team/local/SKILL.md']);
    expect(registry.list(['beta/**']).skills).toEqual([]);
  });

  it('skips a throwing or unreachable upstream without failing the catalog', async () => {
    const good = new FakeUpstream();
    good.addSkill('acme/refunds', { 'SKILL.md': skillMd('refunds') });
    const broken = new FakeUpstream();
    broken.listError = new Error('upstream unreachable');

    const upstreams: SkillUpstream[] = [
      { name: 'alpha', client: good },
      { name: 'broken', client: broken },
    ];

    const registry = await buildSkillRegistry(config({ upstreams: ['alpha', 'broken'] }), upstreams);
    if (!registry) throw new Error('skills registry not built');

    expect(registry.list(['**']).skills.map((skill) => skill.uri)).toEqual([
      'skill://alpha/acme/refunds/SKILL.md',
    ]);
  });

  it('survives a refresh after an upstream vanishes', async () => {
    const upstream = new FakeUpstream();
    upstream.addSkill('acme/refunds', { 'SKILL.md': skillMd('refunds') });
    await writeLocalSkill('team/local', 'local');

    const registry = await buildSkillRegistry(config({ upstreams: true }), [
      { name: 'alpha', client: upstream },
    ]);
    if (!registry) throw new Error('skills registry not built');

    upstream.listError = new Error('gone');
    await expect(registry.refresh()).resolves.toBeDefined();
    expect(registry.list(['**']).skills.map((skill) => skill.uri)).toEqual(['skill://team/local/SKILL.md']);
  });

  it('reports upstream-rejected skills through the registry rejections', async () => {
    const upstream = new FakeUpstream();
    upstream.summaries.push({
      uri: 'skill://acme/refunds/SKILL.md',
      resources: [
        { uri: 'skill://acme/refunds/SKILL.md' },
        { uri: 'skill://acme/refunds/../../secret' },
      ],
    });
    upstream.files.set(uri('acme/refunds'), enc(skillMd('refunds')));

    const registry = await buildSkillRegistry(config({ upstreams: true }), [
      { name: 'alpha', client: upstream },
    ]);
    if (!registry) throw new Error('skills registry not built');

    expect(registry.rejections).toContainEqual(
      expect.objectContaining({ path: 'alpha/acme/refunds', reason: 'invalid-path' }),
    );
  });
});
