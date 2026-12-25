// Operator-facing catalog view: every served skill (unpaginated, ungated) with
// its aggregate digest and size, plus the time of the last successful refresh.

import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  SkillRegistry,
  SkillRegistryNotReadyError,
  aggregateDigest,
  type SkillSource,
  type SkillSourceEntry,
} from '../../../src/services/skills/base.js';

const enc = (value: string): Uint8Array => new TextEncoder().encode(value);
const sha = (value: Uint8Array): string => `sha256:${createHash('sha256').update(value).digest('hex')}`;

function entry(path: string, files: Record<string, string>): { entry: SkillSourceEntry; bytes: Map<string, Uint8Array> } {
  const bytes = new Map<string, Uint8Array>();
  const name = path.split('/').pop() ?? path;
  const listed = Object.entries(files).map(([filePath, text]) => {
    const data = enc(text);
    bytes.set(`${path}\0${filePath}`, data);
    return { path: filePath, digest: sha(data), size: data.byteLength };
  });
  return { entry: { path, frontmatter: { name, description: `${name} skill` }, files: listed }, bytes };
}

function sourceOf(items: ReturnType<typeof entry>[]): SkillSource & { items: ReturnType<typeof entry>[] } {
  return {
    items,
    async scan() {
      return this.items.map((item) => item.entry);
    },
    async readFile(skillPath: string, filePath: string) {
      for (const item of this.items) {
        const data = item.bytes.get(`${skillPath}\0${filePath}`);
        if (data) return data;
      }
      throw new Error('ENOENT');
    },
    async listDir() {
      return [];
    },
  };
}

describe('SkillRegistry.catalog', () => {
  it('throws before the first load', () => {
    const registry = new SkillRegistry({ source: sourceOf([]) });
    expect(() => registry.catalog()).toThrow(SkillRegistryNotReadyError);
    expect(registry.lastRefreshedAt).toBeUndefined();
  });

  it('lists every served skill with digest, file count and total bytes', async () => {
    const alpha = entry('alpha', { 'SKILL.md': '# a\n', 'refs/x.md': 'xx' });
    const beta = entry('team/beta', { 'SKILL.md': '# b\n' });
    const registry = await SkillRegistry.create({ source: sourceOf([beta, alpha]) });

    const catalog = registry.catalog();
    expect(catalog.map((row) => row.path)).toEqual(['alpha', 'team/beta']);
    const row = catalog[0]!;
    expect(row.name).toBe('alpha');
    expect(row.description).toBe('alpha skill');
    expect(row.uri).toBe('skill://alpha/SKILL.md');
    expect(row.fileCount).toBe(2);
    expect(row.totalBytes).toBe(enc('# a\n').byteLength + 2);
    expect(row.digest).toBe(
      aggregateDigest(alpha.entry.files.map((file) => ({ path: file.path, digest: file.digest }))),
    );
  });

  it('is not paginated', async () => {
    const items = Array.from({ length: 7 }, (_, i) => entry(`s${i}`, { 'SKILL.md': `# ${i}\n` }));
    const registry = await SkillRegistry.create({ source: sourceOf(items), pageSize: 2 });
    expect(registry.catalog()).toHaveLength(7);
  });
});

describe('SkillRegistry.lastRefreshedAt', () => {
  it('records the time of each successful refresh', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(1_700_000_000_000));
      const registry = await SkillRegistry.create({ source: sourceOf([entry('a', { 'SKILL.md': '# a\n' })]) });
      expect(registry.lastRefreshedAt).toBe(1_700_000_000_000);

      vi.setSystemTime(new Date(1_700_000_060_000));
      await registry.refresh();
      expect(registry.lastRefreshedAt).toBe(1_700_000_060_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the previous time when a scan fails', async () => {
    const source = sourceOf([entry('a', { 'SKILL.md': '# a\n' })]);
    const registry = await SkillRegistry.create({ source });
    const first = registry.lastRefreshedAt;
    source.scan = async () => {
      throw new Error('boom');
    };
    await expect(registry.refresh()).rejects.toThrow('boom');
    expect(registry.lastRefreshedAt).toBe(first);
  });
});

describe('SkillRegistry.profilesFor', () => {
  it('lists, per skill path, the profiles whose globs admit it (same gate as serving)', async () => {
    const alpha = entry('alpha', { 'SKILL.md': '# a\n' });
    const beta = entry('team/beta', { 'SKILL.md': '# b\n' });
    const registry = await SkillRegistry.create({ source: sourceOf([alpha, beta]) });

    const visible = registry.profilesFor([
      { name: 'workspace', skills: ['*'] },
      { name: 'team', skills: ['team/*'] },
      { name: 'none', skills: [] },
      { name: 'ungated', skills: undefined },
    ]);

    expect(visible.get('alpha')).toEqual(['workspace', 'ungated']);
    expect(visible.get('team/beta')).toEqual(['workspace', 'team', 'ungated']);
  });

  it('matches a local skill by path or name, and a skill of an upstream by its path only', async () => {
    const local = entry('team/deploy', { 'SKILL.md': '# a\n' });
    const upstream = entry('acme/deploy', { 'SKILL.md': '# b\n' });
    const registry = await SkillRegistry.create({
      source: sourceOf([local, { ...upstream, entry: { ...upstream.entry, thirdParty: true } }]),
    });

    const visible = registry.profilesFor([
      { name: 'by-name', skills: ['deploy'] },
      { name: 'by-path', skills: ['acme/*'] },
      { name: 'by-uri', skills: ['skill://acme/**'] },
    ]);

    expect(visible.get('team/deploy')).toEqual(['by-name']);
    expect(visible.get('acme/deploy')).toEqual(['by-path', 'by-uri']);
    expect(registry.list(['deploy']).skills.map((skill) => skill.uri)).toEqual(['skill://team/deploy/SKILL.md']);
  });

  it('throws before the first load', () => {
    const registry = new SkillRegistry({ source: sourceOf([]) });
    expect(() => registry.profilesFor([])).toThrow(SkillRegistryNotReadyError);
  });
});
