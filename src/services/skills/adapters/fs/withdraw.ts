// Filesystem store for withdrawing a served skill.
//
// Withdraw is a MOVE, never a delete: `<dir>/<name>` goes to
// `<dir>/.trash/<name>-<ts>-<rand>` with a single rename(2), so an operator can
// put it back by hand. It joins the per-directory mutex shared with the upload
// writer, so it queues behind an in-flight replace of the same name instead of
// racing its trash/install window. Only a real directory is moved: a symlink or
// plain file at that name is refused untouched. Errors are classified by
// `err.code` only; fs messages carry absolute paths.

import { promises as nodeFs } from 'node:fs';
import * as path from 'node:path';
import { SkillWithdrawError, type SkillWithdrawStore } from '../../withdraw.js';
import { READ_ONLY_CODES, codeOf, moveToTrash, mutexForDir, type UploadFs } from './upload.js';

export interface FsWithdrawStoreOptions {
  dir: string;
  fs?: UploadFs;
}

function classify(err: unknown): SkillWithdrawError {
  if (err instanceof SkillWithdrawError) return err;
  const code = codeOf(err);
  return new SkillWithdrawError(code !== undefined && READ_ONLY_CODES.has(code) ? 'read-only' : 'io');
}

async function isPlainDirectory(fs: UploadFs, target: string): Promise<boolean | undefined> {
  try {
    return (await fs.lstat(target)).isDirectory();
  } catch (err) {
    if (codeOf(err) === 'ENOENT') return undefined;
    throw err;
  }
}

export function createFsWithdrawStore(options: FsWithdrawStoreOptions): SkillWithdrawStore {
  const { dir } = options;
  const fs: UploadFs = options.fs ?? nodeFs;
  const mutex = mutexForDir(dir);

  async function place(name: string): Promise<string | undefined> {
    const plain = await isPlainDirectory(fs, path.join(dir, name));
    if (plain === undefined) return undefined;
    if (!plain) throw new SkillWithdrawError('not-directory');
    const trashed = await moveToTrash(fs, dir, name);
    return trashed === undefined ? undefined : path.basename(trashed);
  }

  return {
    withdraw: (name: string): Promise<string | undefined> =>
      mutex.run(name, () => place(name)).catch((err: unknown) => {
        throw classify(err);
      }),
    list: async (): Promise<readonly string[]> =>
      (await nodeFs.readdir(dir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name),
  };
}
