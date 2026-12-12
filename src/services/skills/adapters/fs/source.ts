// Filesystem SkillSource (ADR 0012 `adapters/fs`).
//
// Every configured root is walked for directories that directly contain a
// SKILL.md. A skill's path is its directory relative to that root; every file
// under it (SKILL.md, nested references, bundled data) is hashed with sha256
// and measured. The port never executes anything.
//
// Guards, all enforced here so a hostile tree cannot exhaust the process:
// - skill/file paths must be safe relative paths (the core helpers reject `..`,
//   absolute paths, NUL and backslashes before anything touches the disk);
// - symlinks are never followed or reported, so an escape link is inert;
// - the per-skill maxFiles / maxTotalBytes caps are checked from file sizes
//   while walking, before any file body is read;
// - unreadable files are dropped and an unreadable SKILL.md drops the skill.

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_TOTAL_BYTES,
  SKILL_FILE_NAME,
  isSafeDirectoryPath,
  isSafeRelativePath,
  originOfPath,
  type AgentRoots,
  type SkillOrigin,
  type SkillSource,
  type SkillSourceDirEntry,
  type SkillSourceEntry,
  type SkillSourceFile,
} from '../../base.js';
import { parseSkillFrontmatter } from './frontmatter.js';

export type FsSkillSkipReason = 'too-many-files' | 'too-large' | 'unreadable';

export interface FsSkillSourceOptions {
  /** Directories scanned for skill subdirectories. Missing roots are skipped. */
  roots: readonly string[];
  /** Per-skill file cap, SKILL.md included; default 512. */
  maxFiles?: number;
  /** Per-skill total byte cap; default 16 MiB. */
  maxTotalBytes?: number;
  /**
   * The agent-authored roots (ADR 0015). A skill whose real directory lies under
   * one is tagged `import` / `learn`, whichever configured root walked it. Both
   * should also be listed in `roots` to be scanned.
   */
  importDir?: string;
  learnDir?: string;
  /** Called once per skill the adapter refuses, for the operator's log. */
  onSkip?: (skillPath: string, reason: FsSkillSkipReason) => void;
}

interface FileMeta {
  /** Path relative to the skill root, `/`-separated. */
  path: string;
  /** Absolute path on disk. */
  abs: string;
  /** Size from lstat, used to enforce the caps before reading bodies. */
  size: number;
}

class SkillLimitExceeded extends Error {
  constructor(readonly reason: 'too-many-files' | 'too-large') {
    super(reason);
  }
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive integer`);
  return value;
}

function sha256(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

/** Whether `child` is strictly under `parent` (both absolute). */
function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export class FsSkillSource implements SkillSource {
  private readonly roots: readonly string[];
  private readonly maxFiles: number;
  private readonly maxTotalBytes: number;
  private readonly onSkip?: (skillPath: string, reason: FsSkillSkipReason) => void;
  private readonly skillDirs = new Map<string, string>();
  private readonly agentDirs: { importDir?: string; learnDir?: string };
  private agentRoots: AgentRoots = {};

  constructor(options: FsSkillSourceOptions) {
    if (!Array.isArray(options.roots)) throw new TypeError('roots must be an array');
    this.roots = [...options.roots];
    this.maxFiles = positiveInteger(options.maxFiles, DEFAULT_MAX_FILES, 'maxFiles');
    this.maxTotalBytes = positiveInteger(options.maxTotalBytes, DEFAULT_MAX_TOTAL_BYTES, 'maxTotalBytes');
    this.onSkip = options.onSkip;
    this.agentDirs = {
      ...(options.importDir === undefined ? {} : { importDir: options.importDir }),
      ...(options.learnDir === undefined ? {} : { learnDir: options.learnDir }),
    };
  }

  async scan(): Promise<readonly SkillSourceEntry[]> {
    this.skillDirs.clear();
    this.agentRoots = await this.realAgentRoots();
    const entries: SkillSourceEntry[] = [];
    for (const root of await this.realRoots()) {
      await this.discover(root, '', entries);
    }
    return entries;
  }

  async readFile(skillPath: string, filePath: string): Promise<Uint8Array> {
    if (!isSafeRelativePath(filePath)) throw new Error(`unsafe skill file path: ${JSON.stringify(filePath)}`);
    const skillDir = await this.resolveSkillDir(skillPath);

    const target = path.join(skillDir, ...filePath.split('/'));
    const stats = await fs.lstat(target);
    if (stats.isSymbolicLink() || !stats.isFile()) throw new Error(`not a regular file: ${filePath}`);

    const realSkillDir = await fs.realpath(skillDir);
    const realTarget = await fs.realpath(target);
    if (!isInside(realSkillDir, realTarget)) throw new Error(`file escapes skill root: ${filePath}`);

    return fs.readFile(realTarget);
  }

  async listDir(skillPath: string, dirPath: string): Promise<readonly SkillSourceDirEntry[]> {
    if (!isSafeDirectoryPath(dirPath)) throw new Error(`unsafe skill directory path: ${JSON.stringify(dirPath)}`);
    const skillDir = await this.resolveSkillDir(skillPath);
    const realSkillDir = await fs.realpath(skillDir);

    const absDir = dirPath === '' ? skillDir : path.join(skillDir, ...dirPath.split('/'));
    const realDir = await fs.realpath(absDir);
    if (dirPath !== '' && !isInside(realSkillDir, realDir)) {
      throw new Error(`directory escapes skill root: ${dirPath}`);
    }

    const dirents = await fs.readdir(absDir, { withFileTypes: true });
    const children: SkillSourceDirEntry[] = [];
    for (const dirent of dirents) {
      if (dirent.isSymbolicLink()) continue;
      if (dirent.isFile()) children.push({ name: dirent.name, kind: 'file' });
      else if (dirent.isDirectory()) children.push({ name: dirent.name, kind: 'directory' });
    }
    return children;
  }

  /** Walk one directory looking for skills; recurse only into non-skill dirs. */
  private async discover(root: string, relDir: string, entries: SkillSourceEntry[]): Promise<void> {
    const absDir = relDir === '' ? root : path.join(root, ...relDir.split('/'));

    let dirents;
    try {
      dirents = await fs.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }

    const children = dirents.filter((dirent) => !dirent.isSymbolicLink());
    const hasSkillMd = children.some((dirent) => dirent.isFile() && dirent.name === SKILL_FILE_NAME);

    // The configured root is a container, never a skill itself: a SKILL.md at
    // the root has no relative path, so recursion keeps looking below it.
    if (hasSkillMd && relDir !== '') {
      const entry = await this.buildEntry(absDir, relDir);
      if (entry) {
        entries.push(entry);
        // First root wins, matching the registry's duplicate-uri rule.
        if (!this.skillDirs.has(relDir)) this.skillDirs.set(relDir, absDir);
      }
      return;
    }

    for (const dirent of children) {
      if (!dirent.isDirectory()) continue;
      // `.staging` and `.trash` (upload scratch space) must never be served.
      // Only discovery skips dot-directories: buildEntry's walk still hashes
      // dot-named children of a skill, so existing digests and approvals hold.
      if (dirent.name.startsWith('.')) continue;
      const childRel = relDir === '' ? dirent.name : `${relDir}/${dirent.name}`;
      await this.discover(root, childRel, entries);
    }
  }

  /** Collect, cap-check and hash every file under one skill directory. */
  private async buildEntry(absDir: string, relDir: string): Promise<SkillSourceEntry | undefined> {
    const files: FileMeta[] = [];
    let total = 0;

    const walk = async (dir: string, rel: string): Promise<void> => {
      let dirents;
      try {
        dirents = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const dirent of dirents) {
        if (dirent.isSymbolicLink()) continue;
        const abs = path.join(dir, dirent.name);
        const childRel = rel === '' ? dirent.name : `${rel}/${dirent.name}`;
        if (dirent.isDirectory()) {
          await walk(abs, childRel);
          continue;
        }
        if (!dirent.isFile()) continue;

        let stats;
        try {
          stats = await fs.lstat(abs);
        } catch {
          continue;
        }
        if (!stats.isFile()) continue;

        total += stats.size;
        files.push({ path: childRel, abs, size: stats.size });
        // Caps are enforced from sizes, before any body is read.
        if (files.length > this.maxFiles) throw new SkillLimitExceeded('too-many-files');
        if (total > this.maxTotalBytes) throw new SkillLimitExceeded('too-large');
      }
    };

    try {
      await walk(absDir, '');
    } catch (error) {
      if (error instanceof SkillLimitExceeded) {
        this.onSkip?.(relDir, error.reason);
        return undefined;
      }
      this.onSkip?.(relDir, 'unreadable');
      return undefined;
    }

    if (!files.some((file) => file.path === SKILL_FILE_NAME)) return undefined;

    const hashed: SkillSourceFile[] = [];
    let skillMd: string | undefined;
    for (const file of files) {
      let bytes: Uint8Array;
      try {
        bytes = await fs.readFile(file.abs);
      } catch {
        // An unreadable SKILL.md makes the skill unusable; other files are
        // simply omitted from the manifest.
        if (file.path === SKILL_FILE_NAME) return undefined;
        continue;
      }
      hashed.push({ path: file.path, digest: sha256(bytes), size: bytes.byteLength });
      if (file.path === SKILL_FILE_NAME) skillMd = new TextDecoder().decode(bytes);
    }
    if (skillMd === undefined) return undefined;

    const origin = await this.originOf(absDir);
    return {
      path: relDir,
      frontmatter: parseSkillFrontmatter(skillMd),
      files: hashed,
      ...(origin === 'operator' ? {} : { origin }),
    };
  }

  /**
   * Origin by where the skill directory really lives, never by which root was
   * walked or what the skill says about itself. If the real path cannot be
   * resolved while an agent root is configured, fail closed to the stricter tag.
   */
  private async originOf(absDir: string): Promise<SkillOrigin> {
    if (this.agentRoots.importDir === undefined && this.agentRoots.learnDir === undefined) return 'operator';
    try {
      return originOfPath(await fs.realpath(absDir), this.agentRoots);
    } catch {
      return this.agentRoots.learnDir === undefined ? 'import' : 'learn';
    }
  }

  /** The configured agent dirs resolved to real paths; missing ones are dropped. */
  private async realAgentRoots(): Promise<AgentRoots> {
    const resolve = async (dir: string | undefined): Promise<string | undefined> => {
      if (dir === undefined) return undefined;
      try {
        return await fs.realpath(path.resolve(dir));
      } catch {
        return undefined;
      }
    };
    const [importDir, learnDir] = await Promise.all([resolve(this.agentDirs.importDir), resolve(this.agentDirs.learnDir)]);
    return {
      ...(importDir === undefined ? {} : { importDir }),
      ...(learnDir === undefined ? {} : { learnDir }),
    };
  }

  /** Configured roots resolved to real absolute paths; missing ones are dropped. */
  private async realRoots(): Promise<string[]> {
    const roots: string[] = [];
    for (const root of this.roots) {
      try {
        const real = await fs.realpath(path.resolve(root));
        const stats = await fs.stat(real);
        if (stats.isDirectory()) roots.push(real);
      } catch {
        // Missing or unreadable root: nothing to scan there.
      }
    }
    return roots;
  }

  /** Map a skill path back to its directory, refusing anything outside a root. */
  private async resolveSkillDir(skillPath: string): Promise<string> {
    if (!isSafeRelativePath(skillPath)) throw new Error(`unsafe skill path: ${JSON.stringify(skillPath)}`);
    const roots = await this.realRoots();

    const mapped = this.skillDirs.get(skillPath);
    if (mapped && roots.some((root) => isInside(root, mapped))) return mapped;

    for (const root of roots) {
      const candidate = path.join(root, ...skillPath.split('/'));
      let stats;
      try {
        stats = await fs.lstat(candidate);
      } catch {
        continue;
      }
      if (stats.isSymbolicLink() || !stats.isDirectory()) continue;

      let real: string;
      try {
        real = await fs.realpath(candidate);
      } catch {
        continue;
      }
      if (isInside(root, real)) return real;
    }

    throw new Error(`unknown skill: ${skillPath}`);
  }
}

export function createFsSkillSource(options: FsSkillSourceOptions): FsSkillSource {
  return new FsSkillSource(options);
}
