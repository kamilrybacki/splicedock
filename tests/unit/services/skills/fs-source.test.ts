// Filesystem SkillSource adapter (ADR 0012 `adapters/fs`).
//
// The adapter walks configured roots, treats every directory that directly
// contains a SKILL.md as a skill, hashes every file, and guards the tree:
// traversal and absolute paths are refused, symlinks are skipped, files that
// cannot be read are dropped, and per-skill caps are enforced before bodies are
// read. These tests pin each of those behaviours with real temp trees.

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFsSkillSource } from '../../../../src/services/skills/adapters/fs/index.js';
import { parseSkillFrontmatter } from '../../../../src/services/skills/adapters/fs/frontmatter.js';
import type { SkillSourceEntry } from '../../../../src/services/skills/base.js';

const enc = (value: string): Uint8Array => new TextEncoder().encode(value);
const dec = (value: Uint8Array): string => new TextDecoder().decode(value);
const sha = (value: Uint8Array): string =>
  `sha256:${createHash('sha256').update(value).digest('hex')}`;

const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

let tmp: string;

async function write(root: string, rel: string, content: string | Uint8Array): Promise<string> {
  const abs = path.join(root, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content);
  return abs;
}

function skillMd(name: string, extraKeys = ''): string {
  return `---\nname: ${name}\ndescription: ${name} skill\n${extraKeys}---\n\n# ${name}\n`;
}

function byPath(entry: SkillSourceEntry): Map<string, { digest: string; size: number }> {
  return new Map(entry.files.map((file) => [file.path, { digest: file.digest, size: file.size }]));
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'splicedock-skills-'));
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

describe('FsSkillSource.scan', () => {
  it('discovers a skill and hashes every file, SKILL.md and nested files included', async () => {
    const root = path.join(tmp, 'skills');
    await write(root, 'acme/billing/refunds/SKILL.md', skillMd('refunds'));
    await write(root, 'acme/billing/refunds/references/a.md', 'alpha');
    await write(root, 'acme/billing/refunds/data.json', '{"a":1}');
    await write(root, 'plain/readme.txt', 'not a skill');

    const source = createFsSkillSource({ roots: [root] });
    const entries = await source.scan();

    expect(entries).toHaveLength(1);
    const entry = entries[0];
    expect(entry.path).toBe('acme/billing/refunds');
    expect(entry.frontmatter).toMatchObject({ name: 'refunds', description: 'refunds skill' });

    const files = byPath(entry);
    expect([...files.keys()].sort()).toEqual(['SKILL.md', 'data.json', 'references/a.md']);
    expect(files.get('SKILL.md')!.digest).toBe(sha(enc(skillMd('refunds'))));
    expect(files.get('SKILL.md')!.size).toBe(enc(skillMd('refunds')).byteLength);
    expect(files.get('references/a.md')).toEqual({ digest: sha(enc('alpha')), size: 5 });
  });

  it('hashes raw bytes, not decoded text', async () => {
    const root = path.join(tmp, 'skills');
    const bytes = Uint8Array.from([0, 255, 128, 10, 0]);
    await write(root, 'bin/SKILL.md', skillMd('bin'));
    await write(root, 'bin/blob.bin', bytes);

    const source = createFsSkillSource({ roots: [root] });
    const [entry] = await source.scan();

    expect(byPath(entry).get('blob.bin')).toEqual({ digest: sha(bytes), size: bytes.byteLength });
  });

  it('reports paths relative to each configured root and scans every root', async () => {
    const first = path.join(tmp, 'first');
    const second = path.join(tmp, 'second');
    await write(first, 'one/SKILL.md', skillMd('one'));
    await write(second, 'deep/two/SKILL.md', skillMd('two'));

    const source = createFsSkillSource({ roots: [first, second] });
    const paths = (await source.scan()).map((entry) => entry.path).sort();

    expect(paths).toEqual(['deep/two', 'one']);
  });

  it('keeps the frontmatter keys other than name and description', async () => {
    const root = path.join(tmp, 'skills');
    await write(root, 'licensed/SKILL.md', skillMd('licensed', 'license: Apache-2.0\n'));

    const [entry] = await createFsSkillSource({ roots: [root] }).scan();

    expect(entry.frontmatter).toEqual({
      name: 'licensed',
      description: 'licensed skill',
      license: 'Apache-2.0',
    });
  });

  it('treats subdirectories of a skill as its files, not as nested skills', async () => {
    const root = path.join(tmp, 'skills');
    await write(root, 'parent/SKILL.md', skillMd('parent'));
    await write(root, 'parent/nested/SKILL.md', skillMd('nested'));

    const entries = await createFsSkillSource({ roots: [root] }).scan();

    expect(entries.map((entry) => entry.path)).toEqual(['parent']);
    expect(byPath(entries[0]).has('nested/SKILL.md')).toBe(true);
  });

  it('skips an unreadable directory root instead of failing the scan', async () => {
    const root = path.join(tmp, 'missing');
    const entries = await createFsSkillSource({ roots: [root] }).scan();
    expect(entries).toEqual([]);
  });

  it('enforces maxFiles before a skill is served', async () => {
    const root = path.join(tmp, 'skills');
    await write(root, 'big/SKILL.md', skillMd('big'));
    await write(root, 'big/a.md', 'a');
    await write(root, 'big/b.md', 'b');

    expect(await createFsSkillSource({ roots: [root], maxFiles: 2 }).scan()).toEqual([]);
    expect((await createFsSkillSource({ roots: [root], maxFiles: 3 }).scan()).map((e) => e.path)).toEqual(['big']);
  });

  it('enforces maxTotalBytes before a skill is served', async () => {
    const root = path.join(tmp, 'skills');
    await write(root, 'big/SKILL.md', skillMd('big'));
    await write(root, 'big/pad.txt', 'x'.repeat(64));

    expect(await createFsSkillSource({ roots: [root], maxTotalBytes: 32 }).scan()).toEqual([]);
    expect((await createFsSkillSource({ roots: [root], maxTotalBytes: 4096 }).scan()).map((e) => e.path)).toEqual([
      'big',
    ]);
  });

  it.skipIf(isRoot)('drops a file it cannot read but keeps the skill', async () => {
    const root = path.join(tmp, 'skills');
    await write(root, 'readable/SKILL.md', skillMd('readable'));
    const secret = await write(root, 'readable/locked.txt', 'secret');
    await fs.chmod(secret, 0o000);

    const [entry] = await createFsSkillSource({ roots: [root] }).scan();

    expect(entry.path).toBe('readable');
    expect(byPath(entry).has('locked.txt')).toBe(false);
  });

  it('skips symlinked files and directories, including ones escaping the root', async () => {
    const root = path.join(tmp, 'skills');
    const outside = path.join(tmp, 'outside');
    await write(outside, 'secret.txt', 'top secret');
    await write(root, 'guarded/SKILL.md', skillMd('guarded'));
    await write(root, 'guarded/ok.txt', 'fine');
    await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'guarded/escape.txt'));
    await fs.symlink(outside, path.join(root, 'guarded/escape-dir'));

    const [entry] = await createFsSkillSource({ roots: [root] }).scan();

    expect(entry.path).toBe('guarded');
    expect([...byPath(entry).keys()].sort()).toEqual(['SKILL.md', 'ok.txt']);
  });
});

describe('FsSkillSource.readFile', () => {
  it('returns the bytes of a file addressed relative to the skill root', async () => {
    const root = path.join(tmp, 'skills');
    await write(root, 'refunds/SKILL.md', skillMd('refunds'));
    await write(root, 'refunds/references/a.md', 'alpha');

    const source = createFsSkillSource({ roots: [root] });
    const bytes = await source.readFile('refunds', 'references/a.md');

    expect(dec(bytes)).toBe('alpha');
  });

  it('refuses a traversal or absolute skill path', async () => {
    const root = path.join(tmp, 'skills');
    await write(root, 'refunds/SKILL.md', skillMd('refunds'));
    await write(tmp, 'outside/SKILL.md', skillMd('outside'));

    const source = createFsSkillSource({ roots: [root] });

    await expect(source.readFile('../outside', 'SKILL.md')).rejects.toThrow();
    await expect(source.readFile('/etc', 'passwd')).rejects.toThrow();
    await expect(source.readFile('refunds/../../outside', 'SKILL.md')).rejects.toThrow();
  });

  it('refuses a traversal or absolute file path', async () => {
    const root = path.join(tmp, 'skills');
    await write(root, 'refunds/SKILL.md', skillMd('refunds'));
    await write(tmp, 'secret.txt', 'secret');

    const source = createFsSkillSource({ roots: [root] });

    await expect(source.readFile('refunds', '../secret.txt')).rejects.toThrow();
    await expect(source.readFile('refunds', '../../secret.txt')).rejects.toThrow();
    await expect(source.readFile('refunds', '/etc/passwd')).rejects.toThrow();
  });

  it('refuses a symlink even when it points inside the root', async () => {
    const root = path.join(tmp, 'skills');
    await write(root, 'refunds/SKILL.md', skillMd('refunds'));
    await fs.symlink(path.join(root, 'refunds/SKILL.md'), path.join(root, 'refunds/alias.md'));

    const source = createFsSkillSource({ roots: [root] });
    await expect(source.readFile('refunds', 'alias.md')).rejects.toThrow();
  });

  it('refuses a symlink that escapes the skill root', async () => {
    const root = path.join(tmp, 'skills');
    const outside = path.join(tmp, 'outside');
    await write(outside, 'secret.txt', 'secret');
    await write(root, 'refunds/SKILL.md', skillMd('refunds'));
    await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'refunds/escape.txt'));

    const source = createFsSkillSource({ roots: [root] });
    await expect(source.readFile('refunds', 'escape.txt')).rejects.toThrow();
  });

  it('refuses a directory', async () => {
    const root = path.join(tmp, 'skills');
    await write(root, 'refunds/SKILL.md', skillMd('refunds'));
    await write(root, 'refunds/references/a.md', 'a');

    const source = createFsSkillSource({ roots: [root] });
    await expect(source.readFile('refunds', 'references')).rejects.toThrow();
  });
});

describe('FsSkillSource.listDir', () => {
  it('lists direct children of the skill root with their kind', async () => {
    const root = path.join(tmp, 'skills');
    await write(root, 'refunds/SKILL.md', skillMd('refunds'));
    await write(root, 'refunds/top.md', 'top');
    await write(root, 'refunds/references/a.md', 'a');

    const source = createFsSkillSource({ roots: [root] });
    const children = await source.listDir('refunds', '');

    expect(children).toEqual(
      expect.arrayContaining([
        { name: 'SKILL.md', kind: 'file' },
        { name: 'top.md', kind: 'file' },
        { name: 'references', kind: 'directory' },
      ]),
    );
  });

  it('lists a subdirectory addressed relative to the skill root', async () => {
    const root = path.join(tmp, 'skills');
    await write(root, 'refunds/SKILL.md', skillMd('refunds'));
    await write(root, 'refunds/references/a.md', 'a');
    await write(root, 'refunds/references/b.md', 'b');

    const source = createFsSkillSource({ roots: [root] });
    const children = await source.listDir('refunds', 'references');

    expect(children.map((child) => child.name).sort()).toEqual(['a.md', 'b.md']);
    expect(children.every((child) => child.kind === 'file')).toBe(true);
  });

  it('omits symlinks from a listing', async () => {
    const root = path.join(tmp, 'skills');
    const outside = path.join(tmp, 'outside');
    await write(outside, 'secret.txt', 'secret');
    await write(root, 'refunds/SKILL.md', skillMd('refunds'));
    await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'refunds/escape.txt'));

    const source = createFsSkillSource({ roots: [root] });
    const children = await source.listDir('refunds', '');

    expect(children.map((child) => child.name)).not.toContain('escape.txt');
  });

  it('refuses traversal and absolute directory paths', async () => {
    const root = path.join(tmp, 'skills');
    await write(root, 'refunds/SKILL.md', skillMd('refunds'));

    const source = createFsSkillSource({ roots: [root] });

    await expect(source.listDir('refunds', '..')).rejects.toThrow();
    await expect(source.listDir('refunds', '../other')).rejects.toThrow();
    await expect(source.listDir('refunds', '/etc')).rejects.toThrow();
    await expect(source.listDir('../outside', '')).rejects.toThrow();
  });

  it('refuses an unknown directory', async () => {
    const root = path.join(tmp, 'skills');
    await write(root, 'refunds/SKILL.md', skillMd('refunds'));

    const source = createFsSkillSource({ roots: [root] });
    await expect(source.listDir('refunds', 'missing')).rejects.toThrow();
  });
});

describe('parseSkillFrontmatter', () => {
  it('parses a YAML frontmatter block and keeps extra keys', () => {
    expect(parseSkillFrontmatter('---\nname: x\ndescription: y\nlicense: MIT\n---\nbody')).toEqual({
      name: 'x',
      description: 'y',
      license: 'MIT',
    });
  });

  it('handles CRLF line endings', () => {
    expect(parseSkillFrontmatter('---\r\nname: x\r\ndescription: y\r\n---\r\nbody')).toEqual({
      name: 'x',
      description: 'y',
    });
  });

  it('returns undefined when the block is absent or unterminated', () => {
    expect(parseSkillFrontmatter('# just markdown\n')).toBeUndefined();
    expect(parseSkillFrontmatter('---\nname: x\ndescription: y\n')).toBeUndefined();
  });

  it('returns undefined for invalid YAML or a non-object document', () => {
    expect(parseSkillFrontmatter('---\nname: [unclosed\n---\n')).toBeUndefined();
    expect(parseSkillFrontmatter('---\n- just\n- a list\n---\n')).toBeUndefined();
  });
});

describe('FsSkillSource.scan dot-directories', () => {
  it('does not discover skills under dot-named directories (.staging, .trash)', async () => {
    const root = path.join(tmp, 'skills');
    await write(root, 'real/SKILL.md', skillMd('real'));
    await write(root, '.staging/abc/SKILL.md', skillMd('abc'));
    await write(root, '.trash/old-1/SKILL.md', skillMd('old-1'));
    await write(root, 'group/.staging/x/SKILL.md', skillMd('x'));

    const entries = await createFsSkillSource({ roots: [root] }).scan();
    expect(entries.map((entry) => entry.path)).toEqual(['real']);
  });

  it('keeps hashing dot-named children INSIDE a skill (digest pin: approvals are digest-bound)', async () => {
    const root = path.join(tmp, 'skills');
    const md = skillMd('hid');
    await write(root, 'hid/SKILL.md', md);
    await write(root, 'hid/.hidden/x', 'secret');
    await write(root, 'hid/.github/workflows/ci.yml', 'on: push');

    const [entry] = await createFsSkillSource({ roots: [root] }).scan();
    expect(entry).toBeDefined();
    const files = byPath(entry as SkillSourceEntry);
    expect([...files.keys()].sort()).toEqual(['.github/workflows/ci.yml', '.hidden/x', 'SKILL.md']);
    expect(files.get('.hidden/x')?.digest).toBe(sha(enc('secret')));
  });
});
