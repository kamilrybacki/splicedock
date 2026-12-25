// Upstream SkillSource: skills proxied from an upstream MCP server.
//
// Reads through the SDK-free UpstreamSkillClient port (the MCP adapter owns the
// transport). All upstream content is untrusted: the adapter fetches every byte
// itself and recomputes sha256, ignoring any digest or size the upstream
// advertised. Paths are validated with the same core helpers as the filesystem
// adapter, so traversal, absolute paths and backslashes are refused before a
// URI is ever requested. A skill that breaks a cap or is unreadable is skipped,
// never failing the whole scan; only a listing failure propagates.

import { createHash } from 'node:crypto';
import {
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_TOTAL_BYTES,
  SKILL_FILE_NAME,
  SkillIntegrityError,
  isSafeDirectoryPath,
  isSafeRelativePath,
  parseSkillUri,
  skillUri,
  type SkillSource,
  type SkillSourceDirEntry,
  type SkillSourceEntry,
  type SkillSourceFile,
} from '../../base.js';
import type {
  UpstreamSkillClient,
  UpstreamSkillSummary,
} from '../../../../contracts/outbound/upstreams/skills.js';
import { parseSkillFrontmatter } from '../fs/frontmatter.js';

export type UpstreamSkillSkipReason =
  | 'invalid-path'
  | 'missing-skill-md'
  | 'too-many-files'
  | 'too-large'
  | 'unreadable';

export interface UpstreamSkillSourceOptions {
  client: UpstreamSkillClient;
  /** Per-skill file cap, SKILL.md included; default 512. */
  maxFiles?: number;
  /** Per-skill total byte cap; default 16 MiB. */
  maxTotalBytes?: number;
  /** Cache file bytes from scan() so readFile() need not refetch; default true. */
  cacheContent?: boolean;
  /** Called once per skill the adapter refuses, for the operator's log. */
  onSkip?: (skillPath: string, reason: UpstreamSkillSkipReason) => void;
}

interface ManifestFile {
  uri: string;
  digest: string;
  size: number;
}

interface Scanned {
  /** skillPath -> filePath -> manifest (uri, locally computed digest and size). */
  readonly manifests: Map<string, Map<string, ManifestFile>>;
  /** skillPath -> filePath -> bytes, filled when caching is on. */
  readonly content: Map<string, Map<string, Uint8Array>>;
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive integer`);
  return value;
}

function sha256(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

const SKILL_MD_SUFFIX = `/${SKILL_FILE_NAME}`;

export class UpstreamSkillSource implements SkillSource {
  private readonly maxFiles: number;
  private readonly maxTotalBytes: number;
  private readonly cacheContent: boolean;
  private readonly onSkip?: (skillPath: string, reason: UpstreamSkillSkipReason) => void;
  /** What the last complete scan found. A scan replaces it at its end, so skills stay readable meanwhile. */
  private scanned: Scanned = { manifests: new Map(), content: new Map() };

  constructor(
    private readonly client: UpstreamSkillClient,
    options: Omit<UpstreamSkillSourceOptions, 'client'> = {},
  ) {
    this.maxFiles = positiveInteger(options.maxFiles, DEFAULT_MAX_FILES, 'maxFiles');
    this.maxTotalBytes = positiveInteger(options.maxTotalBytes, DEFAULT_MAX_TOTAL_BYTES, 'maxTotalBytes');
    this.cacheContent = options.cacheContent ?? true;
    this.onSkip = options.onSkip;
  }

  async scan(): Promise<readonly SkillSourceEntry[]> {
    const summaries = await this.client.listSkills();
    const found: Scanned = { manifests: new Map(), content: new Map() };
    const entries: SkillSourceEntry[] = [];
    for (const summary of summaries) {
      const entry = await this.buildEntry(summary, found);
      if (entry) entries.push(entry);
    }
    this.scanned = found;
    return entries;
  }

  async readFile(skillPath: string, filePath: string): Promise<Uint8Array> {
    if (!isSafeRelativePath(skillPath) || !isSafeRelativePath(filePath)) {
      throw new Error(`unsafe upstream skill path: ${JSON.stringify(`${skillPath}/${filePath}`)}`);
    }
    const { manifests, content } = this.scanned;
    const manifest = manifests.get(skillPath);
    if (!manifest) throw new Error(`unknown upstream skill: ${skillPath}`);
    const file = manifest.get(filePath);
    if (!file) throw new Error(`unknown upstream skill file: ${skillUri(skillPath, filePath)}`);

    const cached = content.get(skillPath)?.get(filePath);
    if (cached !== undefined) return new Uint8Array(cached);

    const bytes = await this.client.readSkillFile(file.uri);
    const digest = sha256(bytes);
    if (bytes.byteLength !== file.size || digest !== file.digest) {
      throw new SkillIntegrityError(
        skillUri(skillPath, filePath),
        `digest mismatch for ${skillUri(skillPath, filePath)}`,
      );
    }
    content.get(skillPath)?.set(filePath, bytes);
    return bytes;
  }

  async listDir(skillPath: string, dirPath: string): Promise<readonly SkillSourceDirEntry[]> {
    if (!isSafeRelativePath(skillPath) || !isSafeDirectoryPath(dirPath)) {
      throw new Error(`unsafe upstream skill path: ${JSON.stringify(`${skillPath}/${dirPath}`)}`);
    }
    const manifest = this.scanned.manifests.get(skillPath);
    if (!manifest) throw new Error(`unknown upstream skill: ${skillPath}`);

    const prefix = dirPath === '' ? '' : `${dirPath}/`;
    const children = new Map<string, 'file' | 'directory'>();
    for (const filePath of manifest.keys()) {
      if (!filePath.startsWith(prefix)) continue;
      const rest = filePath.slice(prefix.length);
      if (rest === '') continue;
      const slash = rest.indexOf('/');
      if (slash === -1) children.set(rest, 'file');
      else children.set(rest.slice(0, slash), 'directory');
    }
    return [...children].map(([name, kind]) => ({ name, kind }));
  }

  /** Fetch, hash and manifest one skill; undefined means it was skipped. */
  private async buildEntry(summary: UpstreamSkillSummary, found: Scanned): Promise<SkillSourceEntry | undefined> {
    const skillPath = this.skillPathOf(summary.uri);
    if (skillPath === undefined) {
      this.skip(summary.uri, 'invalid-path');
      return undefined;
    }

    const fileUris = new Map<string, string>();
    const addFile = (uri: string): boolean => {
      const parsed = parseSkillUri(uri);
      if (parsed === undefined) return false;
      const prefix = `${skillPath}/`;
      if (!parsed.startsWith(prefix)) return false;
      const filePath = parsed.slice(prefix.length);
      if (!isSafeRelativePath(filePath)) return false;
      fileUris.set(filePath, uri);
      return true;
    };

    for (const resource of summary.resources) {
      if (!addFile(resource.uri)) {
        this.skip(skillPath, 'invalid-path');
        return undefined;
      }
    }
    if (!addFile(summary.uri)) {
      this.skip(skillPath, 'invalid-path');
      return undefined;
    }
    if (!fileUris.has(SKILL_FILE_NAME)) {
      this.skip(skillPath, 'missing-skill-md');
      return undefined;
    }
    if (fileUris.size > this.maxFiles) {
      this.skip(skillPath, 'too-many-files');
      return undefined;
    }

    const manifest = new Map<string, ManifestFile>();
    const bytesByPath = new Map<string, Uint8Array>();
    const files: SkillSourceFile[] = [];
    let total = 0;
    let skillMd: string | undefined;

    for (const [filePath, uri] of fileUris) {
      let bytes: Uint8Array;
      try {
        bytes = await this.client.readSkillFile(uri);
      } catch {
        // An unreadable SKILL.md makes the skill unusable; other files are
        // simply omitted from the manifest.
        if (filePath === SKILL_FILE_NAME) {
          this.skip(skillPath, 'unreadable');
          return undefined;
        }
        continue;
      }

      total += bytes.byteLength;
      if (total > this.maxTotalBytes) {
        this.skip(skillPath, 'too-large');
        return undefined;
      }

      const digest = sha256(bytes);
      manifest.set(filePath, { uri, digest, size: bytes.byteLength });
      files.push({ path: filePath, digest, size: bytes.byteLength });
      if (this.cacheContent) bytesByPath.set(filePath, bytes);
      if (filePath === SKILL_FILE_NAME) skillMd = new TextDecoder().decode(bytes);
    }

    if (skillMd === undefined) {
      this.skip(skillPath, 'unreadable');
      return undefined;
    }

    found.manifests.set(skillPath, manifest);
    if (this.cacheContent) found.content.set(skillPath, bytesByPath);
    // Third-party content (ADR 0019): served, never described or linked by discovery hints.
    return { path: skillPath, frontmatter: parseSkillFrontmatter(skillMd), files, thirdParty: true };
  }

  /** Skill directory path from a `skill://<path>/SKILL.md` URI, or undefined. */
  private skillPathOf(uri: string): string | undefined {
    const parsed = parseSkillUri(uri);
    if (parsed === undefined || !parsed.endsWith(SKILL_MD_SUFFIX)) return undefined;
    const skillPath = parsed.slice(0, -SKILL_MD_SUFFIX.length);
    return isSafeRelativePath(skillPath) ? skillPath : undefined;
  }

  private skip(skillPath: string, reason: UpstreamSkillSkipReason): void {
    this.onSkip?.(skillPath, reason);
  }
}

export function createUpstreamSkillSource(options: UpstreamSkillSourceOptions): UpstreamSkillSource {
  return new UpstreamSkillSource(options.client, options);
}
