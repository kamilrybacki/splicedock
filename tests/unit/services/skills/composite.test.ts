// Composite SkillSource: fan a skill scan out over several sources, optionally
// namespacing each child, and route reads back to the owning child.

import { describe, expect, it, vi } from 'vitest';
import {
  SkillNotFoundError,
  type SkillSource,
  type SkillSourceDirEntry,
  type SkillSourceEntry,
} from '../../../../src/services/skills/base.js';
import { createCompositeSkillSource } from '../../../../src/services/skills/composite.js';
import { selectSkillUpstreams } from '../../../../src/services/skills/upstream-selection.js';

const enc = (value: string): Uint8Array => new TextEncoder().encode(value);

function entry(path: string, description: string, files: string[] = ['SKILL.md']): SkillSourceEntry {
  const name = path.split('/').pop() ?? path;
  return {
    path,
    frontmatter: { name, description },
    files: files.map((file) => ({ path: file, digest: `sha256:${'0'.repeat(64)}`, size: 1 })),
  };
}

class FakeSource implements SkillSource {
  readonly entries: SkillSourceEntry[];
  readonly files = new Map<string, Uint8Array>();
  readonly dirs = new Map<string, SkillSourceDirEntry[]>();
  scanError?: Error;
  scanCalls = 0;

  constructor(entries: SkillSourceEntry[] = []) {
    this.entries = entries;
  }

  async scan(): Promise<readonly SkillSourceEntry[]> {
    this.scanCalls += 1;
    if (this.scanError) throw this.scanError;
    return this.entries;
  }

  async readFile(skillPath: string, filePath: string): Promise<Uint8Array> {
    const data = this.files.get(`${skillPath}\0${filePath}`);
    if (!data) throw new Error(`ENOENT: ${skillPath}/${filePath}`);
    return data;
  }

  async listDir(skillPath: string, dirPath: string): Promise<readonly SkillSourceDirEntry[]> {
    return this.dirs.get(`${skillPath}\0${dirPath}`) ?? [];
  }
}

describe('createCompositeSkillSource: scan', () => {
  it('prefixes every entry path with a non-null namespace, keeping frontmatter and files intact', async () => {
    const original = entry('billing/refunds', 'process refunds', ['SKILL.md', 'references/a.md']);
    const child = new FakeSource([original]);

    const composite = createCompositeSkillSource([{ namespace: 'upstream', source: child, label: 'up' }]);
    const scanned = await composite.scan();

    expect(scanned).toHaveLength(1);
    expect(scanned[0].path).toBe('upstream/billing/refunds');
    expect(scanned[0].frontmatter).toBe(original.frontmatter);
    expect(scanned[0].files).toBe(original.files);
  });

  it('leaves paths unchanged for a null namespace (passthrough)', async () => {
    const child = new FakeSource([entry('local/skill', 'local')]);

    const composite = createCompositeSkillSource([{ namespace: null, source: child, label: 'local' }]);

    expect((await composite.scan()).map((e) => e.path)).toEqual(['local/skill']);
  });

  it('does not mutate the child entries', async () => {
    const original = entry('refunds', 'refunds');
    const child = new FakeSource([original]);

    const composite = createCompositeSkillSource([{ namespace: 'ns', source: child, label: 'ns' }]);
    const scanned = await composite.scan();

    expect(original.path).toBe('refunds');
    expect(scanned[0]).not.toBe(original);
  });

  it('skips a failing child, reports it onError, and still returns the other children', async () => {
    const bad = new FakeSource();
    bad.scanError = new Error('boom');
    const good = new FakeSource([entry('good', 'good')]);
    const onError = vi.fn();

    const composite = createCompositeSkillSource(
      [
        { namespace: null, source: bad, label: 'bad' },
        { namespace: 'up', source: good, label: 'good' },
      ],
      onError,
    );
    const scanned = await composite.scan();

    expect(scanned.map((e) => e.path)).toEqual(['up/good']);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith('bad', bad.scanError);
  });

  it('keeps the first entry when two children produce the same final path', async () => {
    const first = new FakeSource([entry('alpha', 'first')]);
    const second = new FakeSource([entry('alpha', 'second')]);

    const composite = createCompositeSkillSource([
      { namespace: null, source: first, label: 'first' },
      { namespace: null, source: second, label: 'second' },
    ]);
    const scanned = await composite.scan();

    expect(scanned).toHaveLength(1);
    expect(scanned[0].frontmatter).toEqual({ name: 'alpha', description: 'first' });
  });

  it('runs every child in parallel', async () => {
    const a = new FakeSource([entry('a', 'a')]);
    const b = new FakeSource([entry('b', 'b')]);
    const composite = createCompositeSkillSource([
      { namespace: null, source: a, label: 'a' },
      { namespace: null, source: b, label: 'b' },
    ]);

    await composite.scan();
    expect(a.scanCalls).toBe(1);
    expect(b.scanCalls).toBe(1);
  });
});

describe('createCompositeSkillSource: readFile and listDir routing', () => {
  it('strips the namespace prefix before reading from the child', async () => {
    const child = new FakeSource();
    child.files.set(`billing/refunds\0SKILL.md`, enc('hello'));
    const composite = createCompositeSkillSource([{ namespace: 'up', source: child, label: 'up' }]);

    const bytes = await composite.readFile('up/billing/refunds', 'SKILL.md');

    expect(new TextDecoder().decode(bytes)).toBe('hello');
  });

  it('routes a passthrough path unchanged', async () => {
    const child = new FakeSource();
    child.files.set(`local/skill\0SKILL.md`, enc('local'));
    const composite = createCompositeSkillSource([{ namespace: null, source: child, label: 'local' }]);

    const bytes = await composite.readFile('local/skill', 'SKILL.md');

    expect(new TextDecoder().decode(bytes)).toBe('local');
  });

  it('routes directory listings by namespace and strips the prefix', async () => {
    const child = new FakeSource();
    child.dirs.set(`skill\0`, [{ name: 'references', kind: 'directory' }]);
    const composite = createCompositeSkillSource([{ namespace: 'up', source: child, label: 'up' }]);

    expect(await composite.listDir('up/skill', '')).toEqual([{ name: 'references', kind: 'directory' }]);
  });

  it('throws SkillNotFoundError for a readFile prefix that matches no child', async () => {
    const composite = createCompositeSkillSource([
      { namespace: 'up', source: new FakeSource(), label: 'up' },
    ]);

    await expect(composite.readFile('other/skill', 'SKILL.md')).rejects.toBeInstanceOf(SkillNotFoundError);
  });

  it('throws SkillNotFoundError for a listDir prefix that matches no child', async () => {
    const composite = createCompositeSkillSource([
      { namespace: 'up', source: new FakeSource(), label: 'up' },
    ]);

    await expect(composite.listDir('other/skill', '')).rejects.toBeInstanceOf(SkillNotFoundError);
  });

  it('prefers a namespaced child over the passthrough child for a matching prefix', async () => {
    const namespaced = new FakeSource();
    namespaced.files.set(`skill\0SKILL.md`, enc('namespaced'));
    const passthrough = new FakeSource();
    passthrough.files.set(`up/skill\0SKILL.md`, enc('passthrough'));

    const composite = createCompositeSkillSource([
      { namespace: null, source: passthrough, label: 'local' },
      { namespace: 'up', source: namespaced, label: 'up' },
    ]);

    const bytes = await composite.readFile('up/skill', 'SKILL.md');
    expect(new TextDecoder().decode(bytes)).toBe('namespaced');
  });
});

describe('createCompositeSkillSource: namespace validation', () => {
  it.each(['', '.', '..', 'a/b', 'a\\b', 'a\0b'])('rejects the unsafe namespace %j', (namespace) => {
    expect(() =>
      createCompositeSkillSource([{ namespace, source: new FakeSource(), label: 'x' }]),
    ).toThrow();
  });
});

describe('selectSkillUpstreams', () => {
  const all = ['alpha', 'beta', 'gamma'] as const;

  it('returns nothing when disabled', () => {
    expect(selectSkillUpstreams(false, all)).toEqual([]);
  });

  it('returns every upstream when enabled', () => {
    expect(selectSkillUpstreams(true, all)).toEqual(['alpha', 'beta', 'gamma']);
  });

  it('returns the named upstreams that exist, in catalog order', () => {
    expect(selectSkillUpstreams(['gamma', 'missing', 'alpha'], all)).toEqual(['alpha', 'gamma']);
  });

  it('returns nothing for an empty name list', () => {
    expect(selectSkillUpstreams([], all)).toEqual([]);
  });

  it('does not mutate the inputs', () => {
    const names = ['beta'];
    expect(selectSkillUpstreams(names, all)).toEqual(['beta']);
    expect(names).toEqual(['beta']);
  });
});

describe('composite source keeps adapter-set origin (ADR 0015)', () => {
  it('passes origin through when it rebuilds entries, and leaves it absent otherwise', async () => {
    const files = [{ path: 'SKILL.md', digest: `sha256:${'a'.repeat(64)}`, size: 1 }];
    const fsLike = {
      scan: async () => [
        { path: 'agent', frontmatter: { name: 'agent', description: 'd' }, files, origin: 'learn' as const },
        { path: 'plain', frontmatter: { name: 'plain', description: 'd' }, files },
      ],
      readFile: async () => new Uint8Array(),
      listDir: async () => [],
    };
    const source = createCompositeSkillSource([{ namespace: null, source: fsLike, label: 'filesystem' }]);
    const entries = await source.scan();
    expect(entries.find((entry) => entry.path === 'agent')?.origin).toBe('learn');
    expect(Object.prototype.hasOwnProperty.call(entries.find((entry) => entry.path === 'plain'), 'origin')).toBe(false);
  });
});
