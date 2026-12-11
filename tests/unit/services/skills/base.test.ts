import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  SkillIntegrityError,
  SkillInvalidCursorError,
  SkillNotFoundError,
  SkillRegistry,
  SkillRegistryNotReadyError,
  isValidSkillName,
  mimeTypeForPath,
  parseSkillUri,
  skillRootUri,
  skillUri,
  type SkillSource,
  type SkillSourceDirEntry,
  type SkillSourceEntry,
} from '../../../../src/services/skills/base.js';

const enc = (value: string): Uint8Array => new TextEncoder().encode(value);
const dec = (value: Uint8Array): string => new TextDecoder().decode(value);
const sha = (value: Uint8Array): string => `sha256:${createHash('sha256').update(value).digest('hex')}`;

class FakeSource implements SkillSource {
  entries: SkillSourceEntry[] = [];
  files = new Map<string, Uint8Array>();
  dirs = new Map<string, SkillSourceDirEntry[]>();
  scanCalls = 0;
  failListDir = false;

  async scan(): Promise<readonly SkillSourceEntry[]> {
    this.scanCalls += 1;
    return this.entries;
  }

  async readFile(skillPath: string, filePath: string): Promise<Uint8Array> {
    const data = this.files.get(`${skillPath}\0${filePath}`);
    if (!data) throw new Error(`ENOENT: ${skillPath}/${filePath}`);
    return data;
  }

  async listDir(skillPath: string, dirPath: string): Promise<readonly SkillSourceDirEntry[]> {
    if (this.failListDir) throw new Error('listDir failed');
    return this.dirs.get(`${skillPath}\0${dirPath}`) ?? [];
  }
}

interface Seeded {
  entry: SkillSourceEntry;
  contents: Map<string, string>;
}

function skillEntry(
  path: string,
  frontmatter: Record<string, unknown>,
  files: Record<string, string> = { 'SKILL.md': `# ${String(frontmatter.name)}\n` },
): Seeded {
  const contents = new Map(Object.entries(files));
  return {
    entry: {
      path,
      frontmatter: { description: `${String(frontmatter.name)} skill`, ...frontmatter },
      files: [...contents].map(([filePath, body]) => {
        const bytes = enc(body);
        return { path: filePath, digest: sha(bytes), size: bytes.byteLength };
      }),
    },
    contents,
  };
}

function seed(
  source: FakeSource,
  path: string,
  frontmatter: Record<string, unknown> = { name: path.split('/').pop() ?? path },
  files?: Record<string, string>,
): SkillSourceEntry {
  const { entry, contents } = skillEntry(path, frontmatter, files);
  source.entries.push(entry);
  for (const [filePath, body] of contents) source.files.set(`${path}\0${filePath}`, enc(body));
  return entry;
}

describe('SkillRegistry: skill entries', () => {
  it('builds SEP-2640 entries with a complete manifest and verbatim frontmatter', async () => {
    const source = new FakeSource();
    seed(
      source,
      'acme/billing/refunds',
      { name: 'refunds', description: 'Process refunds', license: 'Apache-2.0' },
      {
        'SKILL.md': '---\nname: refunds\n---\nbody',
        'examples/email.md': 'email',
        'data.json': '{}',
      },
    );

    const registry = await SkillRegistry.create({ source });
    const entry = registry.get('skill://acme/billing/refunds/SKILL.md');

    expect(entry.uri).toBe('skill://acme/billing/refunds/SKILL.md');
    expect(entry.frontmatter).toEqual({ description: 'Process refunds', name: 'refunds', license: 'Apache-2.0' });
    expect(entry.resources.map((r) => r.uri)).toEqual([
      'skill://acme/billing/refunds/SKILL.md',
      'skill://acme/billing/refunds/data.json',
      'skill://acme/billing/refunds/examples/email.md',
    ]);
    for (const resource of entry.resources) {
      expect(resource.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(resource.size).toBeGreaterThan(0);
    }
  });

  it('exposes the configured ttl and defaults to five minutes', async () => {
    const source = new FakeSource();
    seed(source, 'alpha', { name: 'alpha' });
    expect((await SkillRegistry.create({ source })).ttlMs).toBe(300_000);
    expect((await SkillRegistry.create({ source, ttlMs: 1234 })).ttlMs).toBe(1234);
  });

  it('rejects options that are not positive integers', () => {
    const source = new FakeSource();
    expect(() => new SkillRegistry({ source, maxFiles: 0 })).toThrow(RangeError);
    expect(() => new SkillRegistry({ source, maxTotalBytes: -1 })).toThrow(RangeError);
    expect(() => new SkillRegistry({ source, pageSize: 1.5 })).toThrow(RangeError);
  });

  it('requires refresh before serving', () => {
    const registry = new SkillRegistry({ source: new FakeSource() });
    expect(() => registry.list(['**'])).toThrow(SkillRegistryNotReadyError);
    expect(() => registry.get('skill://x/SKILL.md')).toThrow(SkillRegistryNotReadyError);
    expect(registry.isLoaded).toBe(false);
  });

  it('replaces the catalog atomically on refresh and resets rejections', async () => {
    const source = new FakeSource();
    seed(source, 'alpha', { name: 'alpha' });
    const registry = await SkillRegistry.create({ source });
    expect(registry.list(['**']).skills).toHaveLength(1);

    source.entries = [];
    const rejections = await registry.refresh();
    expect(rejections).toEqual([]);
    expect(registry.rejections).toEqual([]);
    expect(registry.list(['**']).skills).toEqual([]);
    expect(source.scanCalls).toBe(2);
  });
});

describe('SkillRegistry: validation and limits', () => {
  it('rejects names that break the Agent Skills naming rules', async () => {
    const source = new FakeSource();
    for (const [path, name] of [
      ['PDF-Processing', 'PDF-Processing'],
      ['-pdf', '-pdf'],
      ['pdf-', 'pdf-'],
      ['pdf--processing', 'pdf--processing'],
      ['a'.repeat(65), 'a'.repeat(65)],
    ] as const) {
      seed(source, path, { name });
    }
    const registry = await SkillRegistry.create({ source });
    expect(registry.rejections.map((r) => r.reason)).toEqual(Array(5).fill('invalid-name'));
    expect(registry.list(['**']).skills).toEqual([]);
  });

  it('accepts single hyphens and mixed alphanumerics', () => {
    for (const name of ['a', 'pdf-processing', 'a1-b2-c3', 'a'.repeat(64)]) {
      expect(isValidSkillName(name)).toBe(true);
    }
    for (const name of ['', 'A', 'a_b', 'a b', 'a--b', '-a', 'a-', 'a'.repeat(65)]) {
      expect(isValidSkillName(name)).toBe(false);
    }
  });

  it('rejects a URI whose final path segment differs from the frontmatter name', async () => {
    const source = new FakeSource();
    seed(source, 'acme/refunds', { name: 'billing' });
    const registry = await SkillRegistry.create({ source });
    expect(registry.rejections[0].reason).toBe('name-mismatch');
  });

  it('rejects traversal, absolute and unsafe skill paths', async () => {
    const source = new FakeSource();
    for (const path of ['../evil', '/abs/evil', 'a/../evil', 'a/./evil', 'a\\evil']) {
      seed(source, path, { name: 'evil' });
    }
    const registry = await SkillRegistry.create({ source });
    expect(registry.rejections.map((r) => r.reason)).toEqual(Array(5).fill('invalid-path'));
  });

  it('rejects malformed frontmatter and descriptions', async () => {
    const source = new FakeSource();
    source.entries.push({
      path: 'missing-name',
      frontmatter: { description: 'no name' },
      files: [{ path: 'SKILL.md', digest: sha(enc('x')), size: 1 }],
    });
    seed(source, 'empty-description', { name: 'empty-description', description: '' });
    seed(source, 'long-description', { name: 'long-description', description: 'd'.repeat(1025) });
    const registry = await SkillRegistry.create({ source });
    expect(registry.rejections.map((r) => r.reason)).toEqual([
      'invalid-frontmatter',
      'invalid-description',
      'invalid-description',
    ]);
  });

  it('rejects bad resources, duplicates and a missing SKILL.md', async () => {
    const source = new FakeSource();
    const badDigest = seed(source, 'bad-digest', { name: 'bad-digest' });
    badDigest.files = [{ path: 'SKILL.md', digest: 'sha256:xyz', size: 1 }];

    const badSize = seed(source, 'bad-size', { name: 'bad-size' });
    badSize.files = [{ path: 'SKILL.md', digest: sha(enc('x')), size: -1 }];

    const traversal = seed(source, 'traversal', { name: 'traversal' });
    traversal.files = [{ path: '../escape', digest: sha(enc('x')), size: 1 }];

    const duplicate = seed(source, 'duplicate', { name: 'duplicate' });
    duplicate.files = [
      { path: 'SKILL.md', digest: sha(enc('x')), size: 1 },
      { path: 'SKILL.md', digest: sha(enc('y')), size: 1 },
    ];

    seed(source, 'no-skill-md', { name: 'no-skill-md' }, { 'notes.md': 'notes' });

    const registry = await SkillRegistry.create({ source });
    expect(registry.rejections.map((r) => r.reason)).toEqual([
      'invalid-digest',
      'invalid-size',
      'invalid-file',
      'duplicate-file',
      'missing-skill-md',
    ]);
    expect(registry.list(['**']).skills).toEqual([]);
  });

  it('skips skills over the 512-file cap and reports the path', async () => {
    const source = new FakeSource();
    const files: Record<string, string> = { 'SKILL.md': 'x' };
    for (let i = 0; i < 512; i += 1) files[`f${i}.txt`] = 'x';
    seed(source, 'too-many', { name: 'too-many' }, files);

    const registry = await SkillRegistry.create({ source });
    expect(registry.list(['**']).skills).toEqual([]);
    expect(registry.rejections).toHaveLength(1);
    expect(registry.rejections[0]).toMatchObject({
      path: 'too-many',
      reason: 'too-many-files',
      fileCount: 513,
    });
  });

  it('skips skills over the byte cap and reports the path', async () => {
    const source = new FakeSource();
    seed(source, 'too-large', { name: 'too-large' }, { 'SKILL.md': '0123456789' });
    const onReject = vi.fn();
    const registry = await SkillRegistry.create({ source, maxTotalBytes: 5, onReject });
    expect(registry.rejections[0]).toMatchObject({ path: 'too-large', reason: 'too-large', byteCount: 10 });
    expect(onReject).toHaveBeenCalledOnce();
  });

  it('keeps the first of two entries with the same URI and reports the second', async () => {
    const source = new FakeSource();
    seed(source, 'same', { name: 'same' }, { 'SKILL.md': 'first' });
    seed(source, 'same', { name: 'same' }, { 'SKILL.md': 'second' });
    // seed() shares the fake file map; restore the first body so the read matches its manifest.
    source.files.set('same\0SKILL.md', enc('first'));
    const registry = await SkillRegistry.create({ source });
    expect(registry.list(['**']).skills).toHaveLength(1);
    expect(registry.rejections.map((r) => r.reason)).toEqual(['duplicate-uri']);
    expect(dec(await registry.readFile('skill://same/SKILL.md', 'SKILL.md').then((r) => r.bytes))).toBe('first');
  });

  it('rejects a non-array file list and null file entries', async () => {
    const source = new FakeSource();
    source.entries.push({
      path: 'no-files',
      frontmatter: { name: 'no-files', description: 'd' },
      files: undefined as unknown as SkillSourceEntry['files'],
    });
    source.entries.push({
      path: 'null-file',
      frontmatter: { name: 'null-file', description: 'd' },
      files: [null as unknown as SkillSourceEntry['files'][number]],
    });
    const registry = await SkillRegistry.create({ source });
    expect(registry.rejections.map((r) => r.reason)).toEqual(['invalid-file', 'invalid-file']);
  });
});

describe('SkillRegistry: name collisions', () => {
  it('never drops colliding names and disambiguates them by path', async () => {
    const source = new FakeSource();
    seed(source, 'acme/billing/refunds', { name: 'refunds' });
    seed(source, 'acme/support/refunds', { name: 'refunds' });

    const registry = await SkillRegistry.create({ source });
    const page = registry.list(['refunds']);
    expect(page.skills).toHaveLength(2);
    expect(page.skills.map((s) => s.uri)).toEqual([
      'skill://acme/billing/refunds/SKILL.md',
      'skill://acme/support/refunds/SKILL.md',
    ]);
    expect(page.skills.map((s) => s.frontmatter.name)).toEqual(['refunds', 'refunds']);
    expect(page.skills.map((s) => s._meta?.['io.modelcontextprotocol.skills/displayName'])).toEqual([
      'acme/billing/refunds',
      'acme/support/refunds',
    ]);
  });

  it('leaves unique names without a display override', async () => {
    const source = new FakeSource();
    seed(source, 'unique', { name: 'unique' });
    const registry = await SkillRegistry.create({ source });
    expect(registry.get('skill://unique/SKILL.md')._meta).toBeUndefined();
  });
});

describe('SkillRegistry: per-profile filtering', () => {
  async function registryWithSkills(): Promise<SkillRegistry> {
    const source = new FakeSource();
    seed(source, 'acme/one', { name: 'one' });
    seed(source, 'acme/two', { name: 'two' });
    seed(source, 'other/three', { name: 'three' });
    return SkillRegistry.create({ source });
  }

  it('matches globs against the skill name, path and URI', async () => {
    const registry = await registryWithSkills();
    expect(registry.list(['one']).skills.map((s) => s.frontmatter.name)).toEqual(['one']);
    expect(registry.list(['acme/*']).skills.map((s) => s.frontmatter.name)).toEqual(['one', 'two']);
    expect(registry.list(['skill://other/**']).skills.map((s) => s.frontmatter.name)).toEqual(['three']);
  });

  it('treats an empty glob list as no skills', async () => {
    const registry = await registryWithSkills();
    expect(registry.list([]).skills).toEqual([]);
    expect(() => registry.get('skill://acme/one/SKILL.md', [])).toThrow(SkillNotFoundError);
  });

  it('hides skills that match no profile glob behind SkillNotFoundError', async () => {
    const registry = await registryWithSkills();
    expect(() => registry.get('skill://acme/one/SKILL.md', ['other/**'])).toThrow(SkillNotFoundError);
    expect(() => registry.get('skill://acme/one/SKILL.md', ['one'])).not.toThrow();
  });
});

describe('SkillRegistry: list pagination', () => {
  it('pages deterministically and rejects a bad cursor', async () => {
    const source = new FakeSource();
    for (let i = 1; i <= 5; i += 1) seed(source, `s${i}-skill`, { name: `s${i}-skill` });
    const registry = await SkillRegistry.create({ source, pageSize: 2 });

    const first = registry.list(['**']);
    expect(first.skills.map((s) => s.frontmatter.name)).toEqual(['s1-skill', 's2-skill']);
    const second = registry.list(['**'], first.nextCursor);
    expect(second.skills.map((s) => s.frontmatter.name)).toEqual(['s3-skill', 's4-skill']);
    const third = registry.list(['**'], second.nextCursor);
    expect(third.skills.map((s) => s.frontmatter.name)).toEqual(['s5-skill']);
    expect(third.nextCursor).toBeUndefined();

    expect(() => registry.list(['**'], '!!!not-a-cursor!!!')).toThrow(SkillInvalidCursorError);
    expect(() => registry.list(['**'], Buffer.from('99', 'utf8').toString('base64url'))).toThrow(
      SkillInvalidCursorError,
    );
    expect(() => registry.list(['**'], Buffer.from('99999999999999999999', 'utf8').toString('base64url'))).toThrow(
      SkillInvalidCursorError,
    );
    expect(() => registry.list(['**'], Buffer.from('00', 'utf8').toString('base64url'))).toThrow(
      SkillInvalidCursorError,
    );
  });
});

describe('SkillRegistry: file reads', () => {
  async function fixture(): Promise<{ registry: SkillRegistry; source: FakeSource }> {
    const source = new FakeSource();
    seed(source, 'reader', { name: 'reader' }, {
      'SKILL.md': '# reader',
      'notes.md': 'notes',
      'data.json': '{"ok":true}',
    });
    return { registry: await SkillRegistry.create({ source }), source };
  }

  it('returns bytes and the MIME type of a listed file', async () => {
    const { registry } = await fixture();
    const markdown = await registry.readFile('skill://reader/SKILL.md', 'notes.md');
    expect(dec(markdown.bytes)).toBe('notes');
    expect(markdown.mimeType).toBe('text/markdown');

    const json = await registry.readFile('skill://reader/SKILL.md', 'data.json');
    expect(json.mimeType).toBe('application/json');
  });

  it('refuses unlisted files, traversal and ungated skills', async () => {
    const { registry } = await fixture();
    await expect(registry.readFile('skill://reader/SKILL.md', 'nope.md')).rejects.toBeInstanceOf(SkillNotFoundError);
    await expect(registry.readFile('skill://reader/SKILL.md', '../escape')).rejects.toBeInstanceOf(SkillNotFoundError);
    await expect(registry.readFile('skill://reader/SKILL.md', 'notes.md', ['other'])).rejects.toBeInstanceOf(
      SkillNotFoundError,
    );
    await expect(registry.readFile('skill://unknown/SKILL.md', 'notes.md')).rejects.toBeInstanceOf(SkillNotFoundError);
  });

  it('verifies size and digest against the manifest', async () => {
    const { registry, source } = await fixture();
    source.files.set('reader\0notes.md', enc('NOTES'));
    await expect(registry.readFile('skill://reader/SKILL.md', 'notes.md')).rejects.toBeInstanceOf(SkillIntegrityError);

    source.files.set('reader\0notes.md', enc('x'));
    await expect(registry.readFile('skill://reader/SKILL.md', 'notes.md')).rejects.toBeInstanceOf(SkillIntegrityError);
  });

  it('maps a vanished source file to SkillNotFoundError', async () => {
    const { registry, source } = await fixture();
    source.files.delete('reader\0notes.md');
    await expect(registry.readFile('skill://reader/SKILL.md', 'notes.md')).rejects.toBeInstanceOf(SkillNotFoundError);
  });
});

describe('SkillRegistry: directory listing', () => {
  async function fixture(): Promise<SkillRegistry> {
    const source = new FakeSource();
    seed(source, 'pdf-processing', { name: 'pdf-processing' }, { 'SKILL.md': '# pdf' });
    source.dirs.set('pdf-processing\0', [
      { name: 'SKILL.md', kind: 'file' },
      { name: 'templates', kind: 'directory' },
    ]);
    source.dirs.set('pdf-processing\0templates', [
      { name: 'invoice.md', kind: 'file' },
      { name: 'regional', kind: 'directory' },
    ]);
    return SkillRegistry.create({ source });
  }

  it('lists direct children with inode/directory for subdirectories', async () => {
    const registry = await fixture();
    expect((await registry.listDirectory('skill://pdf-processing')).resources).toEqual([
      { uri: 'skill://pdf-processing/SKILL.md', name: 'SKILL.md', mimeType: 'text/markdown' },
      { uri: 'skill://pdf-processing/templates', name: 'templates', mimeType: 'inode/directory' },
    ]);
    expect((await registry.listDirectory('skill://pdf-processing/templates')).resources).toEqual([
      { uri: 'skill://pdf-processing/templates/invoice.md', name: 'invoice.md', mimeType: 'text/markdown' },
      { uri: 'skill://pdf-processing/templates/regional', name: 'regional', mimeType: 'inode/directory' },
    ]);
  });

  it('rejects files, unknown directories and ungated skills', async () => {
    const registry = await fixture();
    await expect(registry.listDirectory('skill://pdf-processing/SKILL.md')).rejects.toBeInstanceOf(SkillNotFoundError);
    await expect(registry.listDirectory('skill://unknown')).rejects.toBeInstanceOf(SkillNotFoundError);
    await expect(registry.listDirectory('skill://pdf-processing', ['other'])).rejects.toBeInstanceOf(SkillNotFoundError);
    await expect(registry.listDirectory('not-a-skill-uri')).rejects.toBeInstanceOf(SkillNotFoundError);
  });

  it('paginates directory children and rejects a bad cursor', async () => {
    const source = new FakeSource();
    seed(source, 'pdf', { name: 'pdf' }, { 'SKILL.md': '# pdf' });
    source.dirs.set('pdf\0', [
      { name: 'a.md', kind: 'file' },
      { name: 'b.md', kind: 'file' },
      { name: 'c.md', kind: 'file' },
    ]);
    const registry = await SkillRegistry.create({ source, directoryPageSize: 2 });
    const first = await registry.listDirectory('skill://pdf');
    expect(first.resources.map((r) => r.name)).toEqual(['a.md', 'b.md']);
    const second = await registry.listDirectory('skill://pdf', undefined, first.nextCursor);
    expect(second.resources.map((r) => r.name)).toEqual(['c.md']);
    expect(second.nextCursor).toBeUndefined();
    await expect(registry.listDirectory('skill://pdf', undefined, '!!!')).rejects.toBeInstanceOf(
      SkillInvalidCursorError,
    );
  });

  it('skips unsafe children and maps a source failure to not found', async () => {
    const source = new FakeSource();
    seed(source, 'pdf', { name: 'pdf' }, { 'SKILL.md': '# pdf' });
    source.dirs.set('pdf\0', [
      { name: '../escape', kind: 'file' },
      { name: 'ok.md', kind: 'file' },
      { name: 'weird', kind: 'socket' as 'file' },
    ]);
    const registry = await SkillRegistry.create({ source });
    expect((await registry.listDirectory('skill://pdf')).resources.map((r) => r.name)).toEqual(['ok.md']);

    source.failListDir = true;
    await expect(registry.listDirectory('skill://pdf')).rejects.toBeInstanceOf(SkillNotFoundError);
  });

  it('uses the longest matching skill for a nested directory URI', async () => {
    const source = new FakeSource();
    seed(source, 'acme', { name: 'acme' }, { 'SKILL.md': '# acme' });
    seed(source, 'acme/child', { name: 'child' }, { 'SKILL.md': '# child' });
    source.dirs.set('acme/child\0', [{ name: 'nested.md', kind: 'file' }]);
    const registry = await SkillRegistry.create({ source });
    expect((await registry.listDirectory('skill://acme/child')).resources.map((r) => r.name)).toEqual(['nested.md']);
  });
});

describe('skill path helpers', () => {
  it('parses and builds skill URIs, rejecting traversal and encoded tricks', () => {
    expect(parseSkillUri('skill://acme/billing/refunds/SKILL.md')).toBe('acme/billing/refunds/SKILL.md');
    expect(parseSkillUri('skill://acme/../evil/SKILL.md')).toBeUndefined();
    expect(parseSkillUri('skill://acme/%2e%2e/evil/SKILL.md')).toBeUndefined();
    expect(parseSkillUri('skill://acme%2f..%2fevil')).toBeUndefined();
    expect(parseSkillUri('skill://acme/./x')).toBeUndefined();
    expect(parseSkillUri('/acme/x')).toBeUndefined();
    expect(parseSkillUri('skill://')).toBeUndefined();
    expect(parseSkillUri('skill://acme/x/')).toBeUndefined();

    expect(skillRootUri('acme/refunds')).toBe('skill://acme/refunds');
    expect(skillUri('acme/refunds')).toBe('skill://acme/refunds/SKILL.md');
    expect(skillUri('acme/refunds', 'references/a.md')).toBe('skill://acme/refunds/references/a.md');
    expect(skillUri('with space', 'a b.md')).toBe('skill://with%20space/a%20b.md');
    expect(parseSkillUri(skillUri('with space', 'a b.md'))).toBe('with space/a b.md');
  });

  it('maps common extensions to MIME types', () => {
    expect(mimeTypeForPath('SKILL.md')).toBe('text/markdown');
    expect(mimeTypeForPath('a/b.json')).toBe('application/json');
    expect(mimeTypeForPath('a/b.yaml')).toBe('application/yaml');
    expect(mimeTypeForPath('a/b.sh')).toBe('application/x-sh');
    expect(mimeTypeForPath('a/b.svg')).toBe('image/svg+xml');
    expect(mimeTypeForPath('a/b.PNG')).toBe('image/png');
    expect(mimeTypeForPath('a/b.unknown')).toBe('application/octet-stream');
  });
});
