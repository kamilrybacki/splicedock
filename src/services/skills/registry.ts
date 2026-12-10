// SkillRegistry: the backend-neutral core of the skills service.
//
// It holds the catalog produced by a SkillSource, validates it against the
// Agent Skills/SEP-2640 rules, enforces the per-skill limits, and applies the
// caller's profile globs on every read. It never touches the filesystem; the
// adapter is a SkillSource port.

import { createHash } from 'node:crypto';
import { minimatch } from 'minimatch';
import {
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_TOTAL_BYTES,
  DEFAULT_PAGE_SIZE,
  DEFAULT_TTL_MS,
  SKILL_DISPLAY_NAME_META,
  SKILL_FILE_NAME,
  SkillIntegrityError,
  SkillInvalidCursorError,
  SkillNotFoundError,
  SkillRegistryNotReadyError,
  type Skill,
  type SkillDirectoryPage,
  type SkillDirectoryResource,
  type SkillFileData,
  type SkillListPage,
  type SkillRejection,
  type SkillSource,
  type SkillSourceDirEntry,
} from './types.js';
import { buildSkill, type RegisteredSkill } from './build.js';
import {
  directoryUri,
  isSafeDirectoryPath,
  isSafeRelativePath,
  isUsableDirectoryChild,
  mimeTypeForPath,
  parseSkillUri,
  skillUri,
} from './paths.js';

export interface SkillRegistryOptions {
  source: SkillSource;
  /** Per-skill file cap; default 512. */
  maxFiles?: number;
  /** Per-skill total byte cap; default 16 MiB. */
  maxTotalBytes?: number;
  /** Freshness hint carried on list/get results; default 5 minutes. */
  ttlMs?: number;
  /** Skills per `list` page; default 100. */
  pageSize?: number;
  /** Children per `listDirectory` page; defaults to `pageSize`. */
  directoryPageSize?: number;
  /** Called once per skill refused during `refresh`. */
  onReject?: (rejection: SkillRejection) => void;
  /**
   * Adapter-level refusals that never reach the registry's scan (for example a
   * skill an upstream adapter skipped). Read on every access so a source that
   * rescans keeps them current.
   */
  extraRejections?: () => readonly SkillRejection[];
}

interface Page<T> {
  items: T[];
  nextCursor?: string;
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive integer`);
  return value;
}

/** Skill directory path encoded in a `skill://<path>/SKILL.md` URI. */
function skillPathOf(skill: Skill): string {
  const decoded = parseSkillUri(skill.uri);
  if (decoded === undefined) return skill.frontmatter.name;
  const suffix = `/${SKILL_FILE_NAME}`;
  return decoded.endsWith(suffix) ? decoded.slice(0, -suffix.length) : decoded;
}

function encodeCursor(offset: number): string {
  return Buffer.from(String(offset), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): number {
  let text: string;
  try {
    text = Buffer.from(cursor, 'base64url').toString('utf8');
  } catch {
    throw new SkillInvalidCursorError(cursor);
  }
  if (!/^(?:0|[1-9][0-9]*)$/.test(text)) throw new SkillInvalidCursorError(cursor);
  const offset = Number(text);
  if (!Number.isSafeInteger(offset)) throw new SkillInvalidCursorError(cursor);
  return offset;
}

function paginate<T>(items: readonly T[], cursor: string | undefined, pageSize: number): Page<T> {
  const offset = cursor === undefined ? 0 : decodeCursor(cursor);
  if (offset > items.length) throw new SkillInvalidCursorError(cursor ?? '');
  const end = Math.min(offset + pageSize, items.length);
  const page: Page<T> = { items: items.slice(offset, end) };
  if (end < items.length) page.nextCursor = encodeCursor(end);
  return page;
}

export class SkillRegistry {
  private readonly source: SkillSource;
  private readonly maxFiles: number;
  private readonly maxTotalBytes: number;
  private readonly pageSize: number;
  private readonly directoryPageSize: number;
  private readonly onReject?: (rejection: SkillRejection) => void;
  private readonly extraRejections?: () => readonly SkillRejection[];
  private readonly _ttlMs: number;

  private entries: RegisteredSkill[] = [];
  private byUri = new Map<string, RegisteredSkill>();
  /** Registered skills sorted by descending path length, for longest-prefix matching. */
  private byPath: RegisteredSkill[] = [];
  private rejectionList: SkillRejection[] = [];
  private loaded = false;

  constructor(options: SkillRegistryOptions) {
    this.source = options.source;
    this.maxFiles = positiveInteger(options.maxFiles, DEFAULT_MAX_FILES, 'maxFiles');
    this.maxTotalBytes = positiveInteger(options.maxTotalBytes, DEFAULT_MAX_TOTAL_BYTES, 'maxTotalBytes');
    this._ttlMs = positiveInteger(options.ttlMs, DEFAULT_TTL_MS, 'ttlMs');
    this.pageSize = positiveInteger(options.pageSize, DEFAULT_PAGE_SIZE, 'pageSize');
    this.directoryPageSize = positiveInteger(options.directoryPageSize, this.pageSize, 'directoryPageSize');
    this.onReject = options.onReject;
    this.extraRejections = options.extraRejections;
  }

  /** Build a registry from a source and return it ready to serve. */
  static async create(options: SkillRegistryOptions): Promise<SkillRegistry> {
    const registry = new SkillRegistry(options);
    await registry.refresh();
    return registry;
  }

  /** Freshness hint for list/get results. */
  get ttlMs(): number {
    return this._ttlMs;
  }

  /** Skills refused during the most recent scan, including adapter-level ones. */
  get rejections(): readonly SkillRejection[] {
    const extra = this.extraRejections?.() ?? [];
    return extra.length === 0 ? this.rejectionList : [...this.rejectionList, ...extra];
  }

  get isLoaded(): boolean {
    return this.loaded;
  }

  /** Number of skills in the current catalog (validated and serveable). */
  get count(): number {
    return this.entries.length;
  }

  /**
   * Scan the source and atomically replace the catalog. Invalid or oversized
   * skills are skipped, collected and reported; a scan failure leaves the
   * previous catalog untouched.
   */
  async refresh(): Promise<readonly SkillRejection[]> {
    const scanned = await this.source.scan();
    const built: RegisteredSkill[] = [];
    const rejections: SkillRejection[] = [];
    const seen = new Set<string>();

    for (const entry of scanned) {
      const result = buildSkill(entry, { maxFiles: this.maxFiles, maxTotalBytes: this.maxTotalBytes });
      if (!result.ok) {
        rejections.push(result.rejection);
        continue;
      }
      const { value } = result;
      if (seen.has(value.skill.uri)) {
        rejections.push({
          path: value.path,
          uri: value.skill.uri,
          reason: 'duplicate-uri',
          message: `duplicate skill uri ${value.skill.uri}`,
        });
        continue;
      }
      seen.add(value.skill.uri);
      built.push(value);
    }

    this.disambiguate(built);
    built.sort((a, b) => (a.skill.uri < b.skill.uri ? -1 : a.skill.uri > b.skill.uri ? 1 : 0));

    this.entries = built;
    this.byUri = new Map(built.map((entry) => [entry.skill.uri, entry]));
    this.byPath = [...built].sort((a, b) => b.path.length - a.path.length || (a.path < b.path ? -1 : 1));
    this.rejectionList = rejections;
    this.loaded = true;

    for (const refused of rejections) this.onReject?.(refused);
    return [...rejections];
  }

  /**
   * Whether a profile's globs admit a skill. Globs are matched against the
   * skill name, path and URI. An absent glob list means "no gating"; an empty
   * list means the profile sees no skills.
   */
  allows(profileGlobs: readonly string[] | undefined, skill: Skill): boolean {
    if (profileGlobs === undefined) return true;
    if (profileGlobs.length === 0) return false;
    const targets = [skillPathOf(skill), skill.frontmatter.name, skill.uri];
    return profileGlobs.some((glob) => targets.some((target) => minimatch(target, glob, { dot: true })));
  }

  /** One page of the skills visible to the profile, sorted by URI. */
  list(profileGlobs: readonly string[], cursor?: string): SkillListPage {
    this.ensureReady();
    const skills = this.entries
      .filter((entry) => this.allows(profileGlobs, entry.skill))
      .map((entry) => entry.skill);
    const page = paginate(skills, cursor, this.pageSize);
    return page.nextCursor === undefined ? { skills: page.items } : { skills: page.items, nextCursor: page.nextCursor };
  }

  /** One skill by its SKILL.md URI; unknown or ungated skills are not found. */
  get(uri: string, profileGlobs?: readonly string[]): Skill {
    this.ensureReady();
    const registered = this.byUri.get(uri);
    if (!registered || !this.allows(profileGlobs, registered.skill)) throw new SkillNotFoundError(uri);
    return registered.skill;
  }

  /**
   * Read one listed file. The bytes are verified against the manifest's size
   * and digest; the registry never returns content that fails either check.
   */
  async readFile(uri: string, file: string, profileGlobs?: readonly string[]): Promise<SkillFileData> {
    this.ensureReady();
    const registered = this.byUri.get(uri);
    if (!registered || !this.allows(profileGlobs, registered.skill)) throw new SkillNotFoundError(uri);
    if (!isSafeRelativePath(file)) throw new SkillNotFoundError(uri);

    const resource = registered.files.get(file);
    if (!resource) throw new SkillNotFoundError(skillUri(registered.path, file));

    let bytes: Uint8Array;
    try {
      bytes = await this.source.readFile(registered.path, file);
    } catch {
      throw new SkillNotFoundError(resource.uri);
    }
    if (bytes.byteLength !== resource.size) {
      throw new SkillIntegrityError(
        resource.uri,
        `size mismatch for ${resource.uri}: expected ${resource.size}, got ${bytes.byteLength}`,
      );
    }
    const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
    if (digest !== resource.digest) {
      throw new SkillIntegrityError(resource.uri, `digest mismatch for ${resource.uri}`);
    }
    return { bytes, mimeType: mimeTypeForPath(file) };
  }

  /**
   * Direct children of a skill directory resource. Subdirectories carry
   * `mimeType: "inode/directory"`; a file URI or unknown directory is not found.
   */
  async listDirectory(
    uri: string,
    profileGlobs?: readonly string[],
    cursor?: string,
  ): Promise<SkillDirectoryPage> {
    this.ensureReady();
    const { registered, dirPath } = this.resolveDirectory(uri, profileGlobs);

    let children: readonly SkillSourceDirEntry[];
    try {
      children = await this.source.listDir(registered.path, dirPath);
    } catch {
      throw new SkillNotFoundError(uri);
    }

    const resources: SkillDirectoryResource[] = [];
    for (const child of children) {
      if (!isUsableDirectoryChild(child)) continue;
      const childPath = dirPath === '' ? child.name : `${dirPath}/${child.name}`;
      resources.push({
        uri:
          child.kind === 'directory'
            ? directoryUri(registered.path, childPath)
            : skillUri(registered.path, childPath),
        name: child.name,
        mimeType: child.kind === 'directory' ? 'inode/directory' : mimeTypeForPath(child.name),
      });
    }
    resources.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    const page = paginate(resources, cursor, this.directoryPageSize);
    return page.nextCursor === undefined
      ? { resources: page.items }
      : { resources: page.items, nextCursor: page.nextCursor };
  }

  private ensureReady(): void {
    if (!this.loaded) throw new SkillRegistryNotReadyError();
  }

  private disambiguate(entries: readonly RegisteredSkill[]): void {
    const byName = new Map<string, RegisteredSkill[]>();
    for (const entry of entries) {
      const group = byName.get(entry.skill.frontmatter.name) ?? [];
      group.push(entry);
      byName.set(entry.skill.frontmatter.name, group);
    }
    for (const group of byName.values()) {
      if (group.length < 2) continue;
      for (const entry of group) {
        entry.skill._meta = { ...(entry.skill._meta ?? {}), [SKILL_DISPLAY_NAME_META]: entry.path };
      }
    }
  }

  private resolveDirectory(
    uri: string,
    profileGlobs: readonly string[] | undefined,
  ): { registered: RegisteredSkill; dirPath: string } {
    const target = parseSkillUri(uri);
    if (target === undefined) throw new SkillNotFoundError(uri);

    const registered = this.byPath.find(
      (entry) => target === entry.path || target.startsWith(`${entry.path}/`),
    );
    if (!registered) throw new SkillNotFoundError(uri);
    if (!this.allows(profileGlobs, registered.skill)) throw new SkillNotFoundError(uri);

    const dirPath = target === registered.path ? '' : target.slice(registered.path.length + 1);
    if (!isSafeDirectoryPath(dirPath)) throw new SkillNotFoundError(uri);
    if (dirPath !== '' && registered.files.has(dirPath)) throw new SkillNotFoundError(uri);
    return { registered, dirPath };
  }
}
