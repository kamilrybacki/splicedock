// Filesystem writer for skill uploads.
//
// A bundle is staged under `<dir>/.staging/<random>` and then installed with a
// single atomic rename to `<dir>/<name>`. The rename is the collision guard:
// renaming a directory onto a non-empty one fails with ENOTEMPTY, so there is no
// exists-then-write window. Replacing first moves the old tree into
// `<dir>/.trash/<name>-<ts>-<rand>`; between the two renames the skill is
// briefly absent, and the old tree is moved back if installing the new one fails.
//
// Modes are never taken from the client: files are 0644, directories 0755, set
// with an explicit chmod because the process umask may strip bits.
// Errors are classified by `err.code` only; fs messages carry absolute paths.

import { randomBytes } from 'node:crypto';
import { promises as nodeFs } from 'node:fs';
import * as path from 'node:path';
import {
  SkillUploadError,
  type BundleCommit,
  type SkillBundleWriter,
} from '../../upload.js';

/** The slice of `fs.promises` the writer uses; injectable so tests can fail it. */
export type UploadFs = Pick<typeof nodeFs, 'mkdir' | 'writeFile' | 'chmod' | 'rename' | 'rm'>;

export interface FsBundleWriterOptions {
  dir: string;
  fs?: UploadFs;
}

const STAGING = '.staging';
const TRASH = '.trash';
const FILE_MODE = 0o644;
const DIR_MODE = 0o755;
const READ_ONLY_CODES = new Set(['EROFS', 'EACCES', 'EPERM']);
const COLLISION_CODES = new Set(['ENOTEMPTY', 'EEXIST', 'ENOTDIR']);

function codeOf(err: unknown): string | undefined {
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

async function install(
  fs: UploadFs,
  dir: string,
  stage: string,
  commit: BundleCommit,
): Promise<void> {
  const target = path.join(dir, commit.name);
  let trashed: string | undefined;
  if (commit.replace) {
    const trashDir = path.join(dir, TRASH);
    await fs.mkdir(trashDir, { recursive: true, mode: DIR_MODE });
    const candidate = path.join(trashDir, `${commit.name}-${Date.now()}-${randomBytes(4).toString('hex')}`);
    try {
      await fs.rename(target, candidate);
      trashed = candidate;
    } catch (err) {
      if (codeOf(err) !== 'ENOENT') throw err; // ENOENT: nothing to replace
    }
  }
  try {
    await fs.rename(stage, target);
  } catch (err) {
    if (trashed !== undefined) {
      // Best effort: put the previous version back so the skill is not lost.
      await fs.rename(trashed, target).catch(() => undefined);
    }
    const code = codeOf(err);
    if (code !== undefined && COLLISION_CODES.has(code)) throw new SkillUploadError('exists');
    throw err;
  }
}

export function createFsBundleWriter(options: FsBundleWriterOptions): SkillBundleWriter {
  const { dir } = options;
  const fs: UploadFs = options.fs ?? nodeFs;
  return {
    async commit(commit: BundleCommit): Promise<void> {
      const stagingRoot = path.join(dir, STAGING);
      const stage = path.join(stagingRoot, randomBytes(8).toString('hex'));
      try {
        await fs.mkdir(stagingRoot, { recursive: true, mode: DIR_MODE });
        await stageBundle(fs, stage, commit);
        await install(fs, dir, stage, commit);
      } catch (err) {
        throw classify(err);
      } finally {
        await fs.rm(stage, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}
