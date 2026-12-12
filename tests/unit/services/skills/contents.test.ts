import { describe, expect, it, vi } from 'vitest';
import {
  createSkillContents,
  MAX_LISTED_FILES,
  MAX_VIEW_BYTES,
  type ContentsRegistryPort,
} from '../../../../src/services/skills/contents.js';
import {
  SkillIntegrityError,
  SkillNotFoundError,
  SkillRegistryNotReadyError,
} from '../../../../src/services/skills/types.js';
import { skillUri } from '../../../../src/services/skills/paths.js';

const enc = (value: string): Uint8Array => new TextEncoder().encode(value);

interface FakeFile {
  path: string;
  bytes: Uint8Array;
}

function fakeRegistry(skillPath: string, files: FakeFile[], sizeOverride: Record<string, number> = {}) {
  const readFile = vi.fn(async (_uri: string, file: string) => {
    const found = files.find((f) => f.path === file);
    if (!found) throw new SkillNotFoundError(`skill://${skillPath}/${file}`);
    return { bytes: found.bytes, mimeType: 'text/plain' };
  });
  const get = vi.fn((uri: string) => {
    if (uri !== skillUri(skillPath)) throw new SkillNotFoundError(uri);
    return {
      resources: files.map((f) => ({
        uri: skillUri(skillPath, f.path),
        digest: 'sha256:00',
        size: sizeOverride[f.path] ?? f.bytes.byteLength,
      })),
    };
  });
  const registry: ContentsRegistryPort = { get, readFile };
  return { registry, get, readFile };
}

describe('createSkillContents.list', () => {
  it('lists relative file paths with sizes, SKILL.md first, rest sorted', async () => {
    const { registry } = fakeRegistry('foo', [
      { path: 'refs/b.md', bytes: enc('b') },
      { path: 'SKILL.md', bytes: enc('skill') },
      { path: 'refs/a.md', bytes: enc('aa') },
    ]);
    const outcome = await createSkillContents({ registry }).list('foo');
    expect(outcome).toEqual({
      ok: true,
      path: 'foo',
      files: [
        { path: 'SKILL.md', size: 5 },
        { path: 'refs/a.md', size: 2 },
        { path: 'refs/b.md', size: 1 },
      ],
      more: 0,
    });
  });

  it('round-trips percent-encoded and unicode names and nested skill paths', async () => {
    const { registry } = fakeRegistry('acme/billing', [
      { path: 'SKILL.md', bytes: enc('s') },
      { path: 'refs/my file.md', bytes: enc('x') },
      { path: 'refs/zażółć.md', bytes: enc('y') },
    ]);
    const outcome = await createSkillContents({ registry }).list('acme/billing');
    expect(outcome).toMatchObject({ ok: true });
    const paths = (outcome as { files: { path: string }[] }).files.map((f) => f.path);
    expect(paths).toEqual(['SKILL.md', 'refs/my file.md', 'refs/zażółć.md']);
  });

  it('caps the list and reports how many were not shown', async () => {
    const many: FakeFile[] = [{ path: 'SKILL.md', bytes: enc('s') }];
    for (let i = 0; i < MAX_LISTED_FILES + 7; i += 1) many.push({ path: `f${String(i).padStart(4, '0')}.md`, bytes: enc('x') });
    const { registry } = fakeRegistry('big', many);
    const outcome = await createSkillContents({ registry }).list('big');
    expect(outcome).toMatchObject({ ok: true, more: 8 });
    const files = (outcome as { files: unknown[] }).files;
    expect(files).toHaveLength(MAX_LISTED_FILES);
    expect((files[0] as { path: string }).path).toBe('SKILL.md');
  });

  it('404 for an unknown skill, 400 for an unsafe path, 503 when not ready', async () => {
    const { registry } = fakeRegistry('foo', []);
    const contents = createSkillContents({ registry });
    expect(await contents.list('nope')).toMatchObject({ ok: false, status: 404, code: 'not_found' });
    expect(await contents.list('../etc')).toMatchObject({ ok: false, status: 400, code: 'invalid_path' });
    const notReady: ContentsRegistryPort = {
      get: () => {
        throw new SkillRegistryNotReadyError();
      },
      readFile: async () => ({ bytes: enc(''), mimeType: 'text/plain' }),
    };
    expect(await createSkillContents({ registry: notReady }).list('foo')).toMatchObject({ ok: false, status: 503 });
  });
});

describe('createSkillContents.read', () => {
  it('returns text content', async () => {
    const { registry } = fakeRegistry('foo', [{ path: 'SKILL.md', bytes: enc('# hello\nżółw') }]);
    const outcome = await createSkillContents({ registry }).read('foo', 'SKILL.md');
    expect(outcome).toMatchObject({ ok: true, kind: 'text', text: '# hello\nżółw', file: 'SKILL.md' });
  });

  it('reads a file whose name has a space (URI round trip)', async () => {
    const { registry, readFile } = fakeRegistry('foo', [
      { path: 'SKILL.md', bytes: enc('s') },
      { path: 'refs/my file.md', bytes: enc('spaced') },
    ]);
    const outcome = await createSkillContents({ registry }).read('foo', 'refs/my file.md');
    expect(outcome).toMatchObject({ ok: true, kind: 'text', text: 'spaced' });
    expect(readFile).toHaveBeenCalledWith(skillUri('foo'), 'refs/my file.md');
  });

  it('refuses an oversize file from the manifest size BEFORE reading it', async () => {
    const { registry, readFile } = fakeRegistry(
      'foo',
      [{ path: 'SKILL.md', bytes: enc('s') }, { path: 'huge.md', bytes: enc('x') }],
      { 'huge.md': MAX_VIEW_BYTES + 1 },
    );
    const outcome = await createSkillContents({ registry }).read('foo', 'huge.md');
    expect(outcome).toMatchObject({ ok: true, kind: 'too_large', size: MAX_VIEW_BYTES + 1, limit: MAX_VIEW_BYTES });
    expect(readFile).not.toHaveBeenCalled();
  });

  it('reports binary content (invalid UTF-8 or NUL) as a notice, not an error', async () => {
    const { registry } = fakeRegistry('foo', [
      { path: 'SKILL.md', bytes: enc('s') },
      { path: 'a.bin', bytes: new Uint8Array([0xff, 0xfe, 0x00, 0x01]) },
      { path: 'nul.txt', bytes: new Uint8Array([0x61, 0x00, 0x62]) },
    ]);
    const contents = createSkillContents({ registry });
    expect(await contents.read('foo', 'a.bin')).toMatchObject({ ok: true, kind: 'binary', size: 4 });
    expect(await contents.read('foo', 'nul.txt')).toMatchObject({ ok: true, kind: 'binary', size: 3 });
  });

  it('404 for a file not in the manifest, 400 for an unsafe file path', async () => {
    const { registry, readFile } = fakeRegistry('foo', [{ path: 'SKILL.md', bytes: enc('s') }]);
    const contents = createSkillContents({ registry });
    expect(await contents.read('foo', 'missing.md')).toMatchObject({ ok: false, status: 404 });
    expect(await contents.read('foo', '../../etc/passwd')).toMatchObject({ ok: false, status: 400, code: 'invalid_path' });
    expect(readFile).not.toHaveBeenCalled();
  });

  it('maps integrity errors to a generic 409 with no path in the message', async () => {
    const registry: ContentsRegistryPort = {
      get: () => ({ resources: [{ uri: skillUri('foo', 'SKILL.md'), digest: 'sha256:00', size: 1 }] }),
      readFile: async () => {
        throw new SkillIntegrityError('skill://foo/SKILL.md', 'digest mismatch for /srv/secret/foo/SKILL.md');
      },
    };
    const outcome = await createSkillContents({ registry }).read('foo', 'SKILL.md');
    expect(outcome).toMatchObject({ ok: false, status: 409, code: 'integrity' });
    expect(JSON.stringify(outcome)).not.toContain('/srv/secret');
  });
});
