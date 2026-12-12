// Filesystem store for skill withdrawal: a withdrawn skill moves to
// `<dir>/.trash` (recoverable), never deleted, and withdraw shares one
// per-directory lock with the upload writer so the two cannot interleave.

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFsBundleWriter, type UploadFs } from '../../../../src/services/skills/adapters/fs/upload.js';
import { createFsWithdrawStore } from '../../../../src/services/skills/adapters/fs/withdraw.js';
import { SkillWithdrawError } from '../../../../src/services/skills/withdraw.js';

const enc = (value: string): Uint8Array => new TextEncoder().encode(value);

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: /srv/secret/location`), { code });
}

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-withdraw-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

async function seed(name: string): Promise<void> {
  await fs.mkdir(path.join(dir, name), { recursive: true });
  await fs.writeFile(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n---\nbody`);
}

describe('createFsWithdrawStore', () => {
  it('moves the skill directory to .trash and returns the entry basename', async () => {
    await seed('foo');
    const store = createFsWithdrawStore({ dir });
    const entry = await store.withdraw('foo');
    expect(entry).toMatch(/^foo-\d+-[0-9a-f]{8}$/);
    await expect(fs.lstat(path.join(dir, 'foo'))).rejects.toMatchObject({ code: 'ENOENT' });
    const kept = await fs.readFile(path.join(dir, '.trash', entry as string, 'SKILL.md'), 'utf8');
    expect(kept).toContain('name: foo');
  });

  it('returns undefined when the directory does not exist', async () => {
    const store = createFsWithdrawStore({ dir });
    expect(await store.withdraw('ghost')).toBeUndefined();
  });

  it('refuses a symlink and a plain file with kind not-directory, leaving them untouched', async () => {
    await seed('real');
    await fs.symlink(path.join(dir, 'real'), path.join(dir, 'link'));
    await fs.writeFile(path.join(dir, 'plain'), 'x');
    const store = createFsWithdrawStore({ dir });
    await expect(store.withdraw('link')).rejects.toMatchObject({ kind: 'not-directory' });
    await expect(store.withdraw('plain')).rejects.toMatchObject({ kind: 'not-directory' });
    expect((await fs.lstat(path.join(dir, 'link'))).isSymbolicLink()).toBe(true);
    expect((await fs.lstat(path.join(dir, 'plain'))).isFile()).toBe(true);
  });

  it('classifies read-only errors by code and hides the message', async () => {
    await seed('foo');
    const failing: UploadFs = {
      mkdir: async () => {
        throw errno('EROFS');
      },
      lstat: fs.lstat,
      rename: fs.rename,
      rm: fs.rm,
      writeFile: fs.writeFile,
      chmod: fs.chmod,
    } as UploadFs;
    const store = createFsWithdrawStore({ dir, fs: failing });
    const err = await store.withdraw('foo').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SkillWithdrawError);
    expect((err as SkillWithdrawError).kind).toBe('read-only');
    expect(String((err as Error).message)).not.toContain('/srv/secret');
  });

  it('classifies other failures as io', async () => {
    await seed('foo');
    const failing = {
      mkdir: fs.mkdir,
      lstat: fs.lstat,
      rename: async () => {
        throw errno('EIO');
      },
      rm: fs.rm,
      writeFile: fs.writeFile,
      chmod: fs.chmod,
    } as UploadFs;
    const store = createFsWithdrawStore({ dir, fs: failing });
    await expect(store.withdraw('foo')).rejects.toMatchObject({ kind: 'io' });
  });

  it('shares one lock with the upload writer: a replace-commit racing a withdraw never loses the skill', async () => {
    await seed('foo');
    // Delay every rename so the replace's trash/install steps would interleave
    // with an unlocked withdraw (which would then see ENOENT -> undefined).
    const slow: UploadFs = {
      mkdir: fs.mkdir,
      lstat: fs.lstat,
      rm: fs.rm,
      writeFile: fs.writeFile,
      chmod: fs.chmod,
      rename: async (from, to) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return fs.rename(from, to);
      },
    } as UploadFs;
    const writer = createFsBundleWriter({ dir, fs: slow });
    const store = createFsWithdrawStore({ dir, fs: slow });
    const commit = writer.commit({
      name: 'foo',
      replace: true,
      files: [{ path: 'SKILL.md', bytes: enc('---\nname: foo\ndescription: new\n---\nnew') }],
    });
    // Let the commit start moving the old tree out before the withdraw is issued.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const withdrawn = store.withdraw('foo');
    const [, entry] = await Promise.all([commit, withdrawn]);
    expect(entry).toBeDefined();
    await expect(fs.lstat(path.join(dir, 'foo'))).rejects.toMatchObject({ code: 'ENOENT' });
    const kept = await fs.readFile(path.join(dir, '.trash', entry as string, 'SKILL.md'), 'utf8');
    expect(kept).toContain('description: new');
  });
});
