// Filesystem writer for skill uploads.
//
// A bundle is staged under `<dir>/.staging/<random>` and then installed with a
// single atomic rename to `<dir>/<name>`. The rename is the collision guard:
// renaming a directory onto a non-empty one fails with ENOTEMPTY, so there is no
// exists-then-write window. Replacing first moves the old tree into
// `<dir>/.trash/<name>-<ts>-<rand>`; between the two renames the skill is
// briefly absent, and the old tree is moved back if installing the new one fails
// (the original error is what surfaces). After a successful replace the trashed
// copy is removed, best effort: it stays in `.trash` only if removal fails, and
// a failed removal never fails the upload.
//
// Commits of the SAME name are serialized in-process by a per-name async mutex,
// so two concurrent `replace` uploads cannot interleave their trash/install
// steps and lose a rollback. `exists` joins the same queue, so it never reports
// a name missing during the trash-to-install window of a replace. The mutex is
// shared per directory (`mutexForDir`), so a withdraw of the same name queues
// behind an in-flight replace instead of racing it. There is no cross-replica
// serialization: between processes the final `rename(2)` stays the guard (a
// loser gets `exists`).
//
// Modes are never taken from the client: files are 0644, directories 0755, set
// with an explicit chmod because the process umask may strip bits.
// Errors are classified by `err.code` only; fs messages carry absolute paths.

import { randomBytes } from 'node:crypto';
import { promises as nodeFs } from 'node:fs';
import * as path from 'node:path';
import { logger } from '../../../../common/logger.js';
import {
  SkillUploadError,
  type BundleCommit,
  type SkillBundleWriter,
} from '../../upload.js';

/** The slice of `fs.promises` the writer uses; injectable so tests can fail it. */
export type UploadFs = Pick<typeof nodeFs, 'mkdir' | 'writeFile' | 'chmod' | 'rename' | 'rm' | 'lstat'>;

export interface FsBundleWriterOptions {
  dir: string;
  fs?: UploadFs;
}

const STAGING = '.staging';
const TRASH = '.trash';
const FILE_MODE = 0o644;
export const DIR_MODE = 0o755;
export const READ_ONLY_CODES: ReadonlySet<string> = new Set(['EROFS', 'EACCES', 'EPERM']);
const COLLISION_CODES = new Set(['ENOTEMPTY', 'EEXIST', 'ENOTDIR']);

export function codeOf(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function classify(err: unknown): SkillUploadError {
  if (err instanceof SkillUploadError) return err;
  const code = codeOf(err);
  return new SkillUploadError(code !== undefined && READ_ONLY_CODES.has(code) ? 'read-only' : 'io');
}

/**
 * `mkdir -p`. On a read-only mount Node answers ENOENT when `recursive` is set;
 * asking again without it gives the real reason.
 */
async function ensureDir(fs: UploadFs, dir: string): Promise<void> {
  try {
    await fs.mkdir(dir, { recursive: true, mode: DIR_MODE });
  } catch (err) {
    if (codeOf(err) !== 'ENOENT') throw err;
    await fs.mkdir(dir, { mode: DIR_MODE });
  }
}

async function stageBundle(fs: UploadFs, stage: string, commit: BundleCommit): Promise<void> {
  await fs.mkdir(stage, { recursive: true, mode: DIR_MODE });
  await fs.chmod(stage, DIR_MODE);
  const madeDirs = new Set<string>([stage]);
  for (const file of commit.files) {
    const dest = path.join(stage, file.path);
    // Create (and chmod) each intermediate directory exactly once, top-down.
    const rel = path.relative(stage, path.dirname(dest));
    let current = stage;
    for (const segment of rel === '' ? [] : rel.split(path.sep)) {
      current = path.join(current, segment);
      if (madeDirs.has(current)) continue;
      await fs.mkdir(current, { mode: DIR_MODE });
      await fs.chmod(current, DIR_MODE);
      madeDirs.add(current);
    }
    await fs.writeFile(dest, file.bytes, { mode: FILE_MODE });
    await fs.chmod(dest, FILE_MODE);
  }
}

/** Moves `<dir>/<name>` into `<dir>/.trash`; resolves to the absolute trash path, or undefined when absent. */
export async function moveToTrash(fs: UploadFs, dir: string, name: string): Promise<string | undefined> {
  const trashDir = path.join(dir, TRASH);
  await ensureDir(fs, trashDir);
  const candidate = path.join(trashDir, `${name}-${Date.now()}-${randomBytes(4).toString('hex')}`);
  try {
    await fs.rename(path.join(dir, name), candidate);
    return candidate;
  } catch (err) {
    if (codeOf(err) !== 'ENOENT') throw err; // ENOENT: nothing to replace
    return undefined;
  }
}

async function install(
  fs: UploadFs,
  dir: string,
  stage: string,
  commit: BundleCommit,
): Promise<void> {
  const target = path.join(dir, commit.name);
  const trashed = commit.replace ? await moveToTrash(fs, dir, commit.name) : undefined;
  try {
    await fs.rename(stage, target);
  } catch (err) {
    if (trashed !== undefined) {
      // Best effort: put the previous version back so the skill is not lost.
      // The install error is the one that surfaces, whatever happens here; a
      // failed rollback is logged server-side (the HTTP client never sees paths).
      await fs.rename(trashed, target).catch((rollbackErr: unknown) => {
        logger.warn('skill upload rollback failed; previous version left in .trash', {
          skill_name: commit.name,
          code: codeOf(rollbackErr),
          trashed,
        });
      });
    }
    const code = codeOf(err);
    if (code !== undefined && COLLISION_CODES.has(code)) throw new SkillUploadError('exists');
    throw err;
  }
  if (trashed !== undefined) {
    // The replace succeeded: drop the old copy. Keep it only if removal fails.
    await fs.rm(trashed, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Serializes async work per key within this process. A failure never blocks the next task. */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(task);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}

const dirMutexes = new Map<string, KeyedMutex>();

/** One mutex per writable root, shared by every writer and withdraw store of that directory. */
export function mutexForDir(dir: string): KeyedMutex {
  const key = path.resolve(dir);
  const existing = dirMutexes.get(key);
  if (existing !== undefined) return existing;
  const created = new KeyedMutex();
  dirMutexes.set(key, created);
  return created;
}

async function present(fs: UploadFs, dir: string, name: string): Promise<boolean> {
  try {
    await fs.lstat(path.join(dir, name));
    return true;
  } catch (err) {
    if (codeOf(err) === 'ENOENT') return false;
    throw classify(err);
  }
}

export function createFsBundleWriter(options: FsBundleWriterOptions): SkillBundleWriter {
  const { dir } = options;
  const fs: UploadFs = options.fs ?? nodeFs;
  const mutex = mutexForDir(dir);

  async function place(commit: BundleCommit): Promise<void> {
    const stagingRoot = path.join(dir, STAGING);
    const stage = path.join(stagingRoot, randomBytes(8).toString('hex'));
    try {
      await ensureDir(fs, stagingRoot);
      await stageBundle(fs, stage, commit);
      await install(fs, dir, stage, commit);
    } catch (err) {
      const failure = classify(err);
      // The client only sees the kind; the operator needs the reason.
      if (failure.kind === 'io') logger.warn('skill could not be written', { skill_name: commit.name, code: codeOf(err) ?? 'unknown' });
      throw failure;
    } finally {
      await fs.rm(stage, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  return {
    commit: (commit: BundleCommit): Promise<void> => mutex.run(commit.name, () => place(commit)),
    // Queued behind any in-flight commit of the same name, so it never observes the
    // brief absence between moveToTrash and the install rename of a replace.
    exists: (name: string): Promise<boolean> => mutex.run(name, () => present(fs, dir, name)),
  };
}
