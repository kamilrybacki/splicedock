// Upstream SkillSource adapter (skills over MCP, ADR 0012 follow-up).
//
// Reads skills through the SDK-free UpstreamSkillClient port. These tests fake
// the upstream: no network. They pin that upstream content is untrusted (the
// adapter recomputes digests itself), that traversal is refused, that per-skill
// caps skip one skill without failing the scan, and that content served from
// the cache is not refetched while a refetch is re-verified.

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createUpstreamSkillSource,
  type UpstreamSkillSkipReason,
} from '../../../../src/services/skills/adapters/upstream/source.js';
import {
  SkillIntegrityError,
  type SkillSourceEntry,
} from '../../../../src/services/skills/base.js';
import type {
  UpstreamSkillClient,
  UpstreamSkillSummary,
} from '../../../../src/contracts/outbound/upstreams/skills.js';

const enc = (value: string): Uint8Array => new TextEncoder().encode(value);
const dec = (value: Uint8Array): string => new TextDecoder().decode(value);
const sha = (value: Uint8Array): string =>
  `sha256:${createHash('sha256').update(value).digest('hex')}`;

class FakeUpstream implements UpstreamSkillClient {
  supported = true;
  summaries: UpstreamSkillSummary[] = [];
  files = new Map<string, Uint8Array>();
  fail = new Set<string>();
  listError: Error | undefined;
  reads = 0;

  supportsSkills(): boolean {
    return this.supported;
  }

  async listSkills(): Promise<readonly UpstreamSkillSummary[]> {
    if (this.listError) throw this.listError;
    return this.supported ? this.summaries : [];
  }

  async readSkillFile(uri: string): Promise<Uint8Array> {
    this.reads += 1;
    if (this.fail.has(uri)) throw new Error(`cannot read ${uri}`);
    const bytes = this.files.get(uri);
    if (!bytes) throw new Error(`missing ${uri}`);
    return bytes;
  }
}

function uri(path: string, file = 'SKILL.md'): string {
  return `skill://${path}/${file}`;
}

function addSkill(
  upstream: FakeUpstream,
  path: string,
  files: Record<string, string | Uint8Array>,
): UpstreamSkillSummary {
  const summary: UpstreamSkillSummary = {
    uri: uri(path),
    resources: Object.keys(files).map((file) => ({ uri: uri(path, file) })),
  };
  upstream.summaries.push(summary);
  for (const [file, content] of Object.entries(files)) {
    upstream.files.set(uri(path, file), typeof content === 'string' ? enc(content) : content);
  }
  return summary;
}

function skillMd(name: string, extraKeys = ''): string {
  return `---\nname: ${name}\ndescription: ${name} skill\n${extraKeys}---\n\n# ${name}\n`;
}

function byPath(entry: SkillSourceEntry): Map<string, { digest: string; size: number }> {
  return new Map(entry.files.map((file) => [file.path, { digest: file.digest, size: file.size }]));
}

describe('UpstreamSkillSource.scan', () => {
  it('returns an empty catalog when the upstream does not support skills', async () => {
    const upstream = new FakeUpstream();
    upstream.supported = false;
    addSkill(upstream, 'alpha', { 'SKILL.md': skillMd('alpha') });

    expect(await createUpstreamSkillSource({ client: upstream }).scan()).toEqual([]);
  });

  it('discovers a skill and hashes every fetched file locally', async () => {
    const upstream = new FakeUpstream();
    addSkill(upstream, 'acme/refunds', {
      'SKILL.md': skillMd('refunds'),
      'references/a.md': 'alpha',
      'data.bin': Uint8Array.from([0, 255, 128]),
    });

    const [entry] = await createUpstreamSkillSource({ client: upstream }).scan();

    expect(entry.path).toBe('acme/refunds');
    expect(entry.frontmatter).toMatchObject({ name: 'refunds', description: 'refunds skill' });

    const files = byPath(entry);
    expect([...files.keys()].sort()).toEqual(['SKILL.md', 'data.bin', 'references/a.md']);
    expect(files.get('SKILL.md')).toEqual({
      digest: sha(enc(skillMd('refunds'))),
      size: enc(skillMd('refunds')).byteLength,
    });
    expect(files.get('references/a.md')).toEqual({ digest: sha(enc('alpha')), size: 5 });
    expect(files.get('data.bin')).toEqual({
      digest: sha(Uint8Array.from([0, 255, 128])),
      size: 3,
    });
  });

  it('never trusts an upstream-claimed digest or size', async () => {
    const upstream = new FakeUpstream();
    const summary = addSkill(upstream, 'alpha', { 'SKILL.md': skillMd('alpha') });
    (summary.resources[0] as { uri: string; digest?: string; size?: number }).digest =
      `sha256:${'0'.repeat(64)}`;
    (summary.resources[0] as { uri: string; digest?: string; size?: number }).size = 999;

    const [entry] = await createUpstreamSkillSource({ client: upstream }).scan();

    expect(byPath(entry).get('SKILL.md')).toEqual({
      digest: sha(enc(skillMd('alpha'))),
      size: enc(skillMd('alpha')).byteLength,
    });
  });

  it('keeps frontmatter keys other than name and description', async () => {
    const upstream = new FakeUpstream();
    addSkill(upstream, 'licensed', { 'SKILL.md': skillMd('licensed', 'license: Apache-2.0\n') });

    const [entry] = await createUpstreamSkillSource({ client: upstream }).scan();

    expect(entry.frontmatter).toEqual({
      name: 'licensed',
      description: 'licensed skill',
      license: 'Apache-2.0',
    });
  });

  it('refuses a manifest whose paths escape the skill root', async () => {
    const upstream = new FakeUpstream();
    upstream.summaries.push({
      uri: 'skill://acme/refunds/SKILL.md',
      resources: [
        { uri: 'skill://acme/refunds/SKILL.md' },
        { uri: 'skill://acme/refunds/../../secret' },
      ],
    });
    upstream.files.set('skill://acme/refunds/SKILL.md', enc(skillMd('refunds')));

    const reasons: UpstreamSkillSkipReason[] = [];
    const source = createUpstreamSkillSource({
      client: upstream,
      onSkip: (_path, reason) => reasons.push(reason),
    });

    expect(await source.scan()).toEqual([]);
    expect(reasons).toEqual(['invalid-path']);
  });

  it('refuses an absolute, backslash or traversal skill URI', async () => {
    const upstream = new FakeUpstream();
    for (const bad of ['skill:///abs/SKILL.md', 'skill://a\\b/SKILL.md', 'skill://../evil/SKILL.md']) {
      upstream.summaries.push({ uri: bad, resources: [{ uri: bad }] });
      upstream.files.set(bad, enc(skillMd('evil')));
    }

    const reasons: UpstreamSkillSkipReason[] = [];
    const source = createUpstreamSkillSource({
      client: upstream,
      onSkip: (_path, reason) => reasons.push(reason),
    });

    expect(await source.scan()).toEqual([]);
    expect(reasons).toEqual(['invalid-path', 'invalid-path', 'invalid-path']);
  });

  it('skips a skill over the file cap but keeps the rest', async () => {
    const upstream = new FakeUpstream();
    addSkill(upstream, 'big', { 'SKILL.md': skillMd('big'), 'a.txt': 'a', 'b.txt': 'b' });
    addSkill(upstream, 'small', { 'SKILL.md': skillMd('small') });

    const reasons: UpstreamSkillSkipReason[] = [];
    const source = createUpstreamSkillSource({
      client: upstream,
      maxFiles: 2,
      onSkip: (_path, reason) => reasons.push(reason),
    });

    expect((await source.scan()).map((entry) => entry.path)).toEqual(['small']);
    expect(reasons).toEqual(['too-many-files']);
  });

  it('skips a skill over the byte cap but keeps the rest', async () => {
    const upstream = new FakeUpstream();
    addSkill(upstream, 'big', { 'SKILL.md': skillMd('big'), 'pad.txt': 'x'.repeat(64) });
    addSkill(upstream, 'small', { 'SKILL.md': skillMd('small') });

    const reasons: UpstreamSkillSkipReason[] = [];
    const source = createUpstreamSkillSource({
      client: upstream,
      maxTotalBytes: 80,
      onSkip: (_path, reason) => reasons.push(reason),
    });

    expect((await source.scan()).map((entry) => entry.path)).toEqual(['small']);
    expect(reasons).toEqual(['too-large']);
  });

  it('fetches SKILL.md from the skill URI even when the manifest omits it', async () => {
    const upstream = new FakeUpstream();
    upstream.summaries.push({
      uri: 'skill://notes/SKILL.md',
      resources: [{ uri: 'skill://notes/other.md' }],
    });
    upstream.files.set('skill://notes/SKILL.md', enc(skillMd('notes')));
    upstream.files.set('skill://notes/other.md', enc('other'));

    const [entry] = await createUpstreamSkillSource({ client: upstream }).scan();

    expect(entry.path).toBe('notes');
    expect(entry.files.map((file) => file.path).sort()).toEqual(['SKILL.md', 'other.md']);
  });

  it('surfaces a listing failure instead of returning a partial catalog', async () => {
    const upstream = new FakeUpstream();
    upstream.listError = new Error('upstream down');

    await expect(createUpstreamSkillSource({ client: upstream }).scan()).rejects.toThrow('upstream down');
  });

  it('skips a skill whose SKILL.md cannot be fetched but keeps the others', async () => {
    const upstream = new FakeUpstream();
    const broken = addSkill(upstream, 'broken', { 'SKILL.md': skillMd('broken') });
    upstream.fail.add(broken.uri);
    addSkill(upstream, 'ok', { 'SKILL.md': skillMd('ok') });

    const reasons: UpstreamSkillSkipReason[] = [];
    const source = createUpstreamSkillSource({
      client: upstream,
      onSkip: (_path, reason) => reasons.push(reason),
    });

    expect((await source.scan()).map((entry) => entry.path)).toEqual(['ok']);
    expect(reasons).toEqual(['unreadable']);
  });

  it('omits a supporting file that cannot be fetched but keeps the skill', async () => {
    const upstream = new FakeUpstream();
    addSkill(upstream, 'alpha', { 'SKILL.md': skillMd('alpha'), 'notes.md': 'notes' });
    upstream.fail.add(uri('alpha', 'notes.md'));

    const [entry] = await createUpstreamSkillSource({ client: upstream }).scan();

    expect(entry.path).toBe('alpha');
    expect(byPath(entry).has('notes.md')).toBe(false);
  });
});

describe('UpstreamSkillSource.readFile', () => {
  it('serves from the scan cache without refetching', async () => {
    const upstream = new FakeUpstream();
    addSkill(upstream, 'alpha', { 'SKILL.md': skillMd('alpha'), 'notes.md': 'notes' });
    const source = createUpstreamSkillSource({ client: upstream });
    await source.scan();
    const readsAfterScan = upstream.reads;

    expect(dec(await source.readFile('alpha', 'notes.md'))).toBe('notes');
    expect(upstream.reads).toBe(readsAfterScan);
  });

  it('keeps skills readable while the next scan runs, and after one that failed', async () => {
    const upstream = new FakeUpstream();
    addSkill(upstream, 'alpha', { 'SKILL.md': skillMd('alpha'), 'notes.md': 'notes' });
    const source = createUpstreamSkillSource({ client: upstream });
    await source.scan();

    let list!: () => void;
    const listed = new Promise<void>((resolve) => { list = resolve; });
    upstream.listSkills = async () => { await listed; return upstream.summaries; };
    upstream.files.set(uri('alpha', 'notes.md'), enc('new notes'));
    const next = source.scan();
    expect(dec(await source.readFile('alpha', 'notes.md'))).toBe('notes');
    expect(await source.listDir('alpha', '')).toHaveLength(2);
    list();
    await next;
    expect(dec(await source.readFile('alpha', 'notes.md'))).toBe('new notes');

    upstream.listSkills = async () => { throw new Error('gone'); };
    await expect(source.scan()).rejects.toThrow('gone');
    expect(dec(await source.readFile('alpha', 'notes.md'))).toBe('new notes');
  });

  it('refetches and re-verifies the digest when content is not cached', async () => {
    const upstream = new FakeUpstream();
    addSkill(upstream, 'alpha', { 'SKILL.md': skillMd('alpha'), 'notes.md': 'notes' });
    const source = createUpstreamSkillSource({ client: upstream, cacheContent: false });
    await source.scan();

    upstream.files.set(uri('alpha', 'notes.md'), enc('tampered'));

    await expect(source.readFile('alpha', 'notes.md')).rejects.toBeInstanceOf(SkillIntegrityError);
  });

  it('refuses traversal, absolute paths and unknown files', async () => {
    const upstream = new FakeUpstream();
    addSkill(upstream, 'alpha', { 'SKILL.md': skillMd('alpha') });
    const source = createUpstreamSkillSource({ client: upstream });
    await source.scan();

    await expect(source.readFile('../evil', 'SKILL.md')).rejects.toThrow();
    await expect(source.readFile('alpha', '../secret')).rejects.toThrow();
    await expect(source.readFile('alpha', '/etc/passwd')).rejects.toThrow();
    await expect(source.readFile('alpha', 'missing.md')).rejects.toThrow();
    await expect(source.readFile('unknown', 'SKILL.md')).rejects.toThrow();
  });
});

describe('UpstreamSkillSource.listDir', () => {
  it('lists direct children from the scanned manifest', async () => {
    const upstream = new FakeUpstream();
    addSkill(upstream, 'alpha', {
      'SKILL.md': skillMd('alpha'),
      'top.md': 'top',
      'references/a.md': 'a',
    });
    const source = createUpstreamSkillSource({ client: upstream });
    await source.scan();

    const root = await source.listDir('alpha', '');
    expect(root).toEqual(
      expect.arrayContaining([
        { name: 'SKILL.md', kind: 'file' },
        { name: 'top.md', kind: 'file' },
        { name: 'references', kind: 'directory' },
      ]),
    );

    expect(await source.listDir('alpha', 'references')).toEqual([{ name: 'a.md', kind: 'file' }]);
  });

  it('refuses traversal and unknown skills', async () => {
    const upstream = new FakeUpstream();
    addSkill(upstream, 'alpha', { 'SKILL.md': skillMd('alpha') });
    const source = createUpstreamSkillSource({ client: upstream });
    await source.scan();

    await expect(source.listDir('alpha', '..')).rejects.toThrow();
    await expect(source.listDir('alpha', '/abs')).rejects.toThrow();
    await expect(source.listDir('unknown', '')).rejects.toThrow();
  });
});
