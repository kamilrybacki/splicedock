// Atomic, manifest-bound reads of a whole skill or one of its files.
//
// The reader works on one immutable RegisteredSkill snapshot (every refresh
// builds new objects, so a snapshot never changes underneath it). It verifies
// every byte against that snapshot's manifest and, once all reads are done,
// confirms the live registry still serves the same content to the same caller.
// If it does not, nothing is returned: a refresh can never yield a partial or
// mixed bundle. The registry supplies profile gating, scanner/review holds and
// source reads through the BundleHost port; nothing here touches a filesystem.

import { createHash } from 'node:crypto';
import type { RegisteredSkill } from './build.js';
import { aggregateDigest } from './scan/index.js';
import { mimeTypeForPath, parseSkillUri } from './paths.js';
import {
  SKILL_FILE_NAME,
  SkillBundleUnavailableError,
  SkillChangedError,
  SkillError,
  SkillIntegrityError,
  SkillNotFoundError,
  type Skill,
  type SkillResource,
} from './types.js';

/**
 * Digest of a whole skill manifest. This is the registry's canonical review
 * digest (`aggregateDigest`), so a `bundleDigest` equals the `digest` an
 * operator approves in the review flow:
 *
 *   1. pairs = [[relativePath, "sha256:<hex of the file's raw bytes>"], ...],
 *      one per file, SKILL.md included; relativePath is the decoded,
 *      `/`-separated path under the skill root (never the percent-encoded URI);
 *   2. sort the pairs by path, then by digest, comparing JavaScript strings by
 *      UTF-16 code unit (`<` / `>`; not locale- or code-point-aware);
 *   3. text = JSON.stringify(pairs), compact, no whitespace; non-ASCII
 *      characters stay literal, only `"`, `\` and control characters escape;
 *   4. result = "sha256:" + lowercase hex SHA-256 of the UTF-8 bytes of text.
 */
export function manifestDigest(files: ReadonlyMap<string, SkillResource>): string {
  return aggregateDigest([...files].map(([path, resource]) => ({ path, digest: resource.digest })));
}

/** Check bytes against one manifest entry; throws SkillIntegrityError on a mismatch. */
export function verifyResourceBytes(resource: SkillResource, bytes: Uint8Array): void {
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
}

/** Manifest metadata of one file. */
export interface SkillManifestFile {
  /** Path relative to the skill root, decoded and `/`-separated. */
  readonly path: string;
  readonly uri: string;
  readonly mimeType: string;
  readonly size: number;
  /** `sha256:<64 lowercase hex>` of the raw bytes. */
  readonly digest: string;
}

/** A skill's manifest at one instant, without any file content. */
export interface SkillManifest {
  readonly skill: Skill;
  /** Digest of the whole manifest; see `manifestDigest`. */
  readonly bundleDigest: string;
  /** Every file, sorted by path. */
  readonly files: readonly SkillManifestFile[];
  readonly totalBytes: number;
}

/** A verified file: manifest metadata plus its raw bytes. */
export interface SkillFileContent extends SkillManifestFile {
  readonly bytes: Uint8Array;
}

/** Every file of one skill, all verified against one manifest snapshot. */
export interface SkillBundleData {
  readonly skill: Skill;
  readonly bundleDigest: string;
  readonly files: readonly SkillFileContent[];
  readonly totalBytes: number;
}

/** One verified file and the manifest it belongs to. */
export interface SkillResourceData {
  readonly skill: Skill;
  readonly bundleDigest: string;
  readonly file: SkillFileContent;
}

/** SKILL.md bytes together with the manifest digest of the same snapshot. */
export interface SkillDocumentData {
  readonly skill: Skill;
  readonly bundleDigest: string;
  readonly bytes: Uint8Array;
}

export interface SkillResourceOptions {
  /** Called with the file's manifest entry before it is read; throw to refuse. */
  readonly precheck?: (file: SkillManifestFile) => void;
}

export interface SkillBundleOptions {
  /**
   * Called with the manifest before any file is read. Throw to refuse the read
   * (for example when the encoded response would exceed a size limit).
   */
  readonly precheck?: (manifest: SkillManifest) => void;
}

/** What the registry provides to the reader; all gating lives behind it. */
export interface BundleHost {
  /** A served skill the profile may see, by SKILL.md URI. */
  lookup(uri: string, globs: readonly string[] | undefined): RegisteredSkill | undefined;
  /** Visible skills whose directory is a prefix of the resource URI, longest first. */
  owners(resourceUri: string, globs: readonly string[] | undefined): readonly { registered: RegisteredSkill; file: string }[];
  /** Whether a skill-relative path sits inside a skill the scanner held back. */
  isBlocked(path: string): boolean;
  readSource(skillPath: string, file: string): Promise<Uint8Array>;
  /** Whether a refresh is running, so the source may be ahead of the catalog. */
  refreshing(): boolean;
}

/** Everything `createBundleHost` needs from the registry's live state. */
export interface BundleHostDeps {
  catalog(): { byUri: ReadonlyMap<string, RegisteredSkill>; byPath: readonly RegisteredSkill[] };
  allows(globs: readonly string[] | undefined, skill: Skill): boolean;
  isBlocked(path: string): boolean;
  readSource(skillPath: string, file: string): Promise<Uint8Array>;
  refreshing(): boolean;
}

/** Build the reader's host port on top of the registry's gating and source. */
export function createBundleHost(deps: BundleHostDeps): BundleHost {
  return {
    lookup(uri, globs) {
      const registered = deps.catalog().byUri.get(uri);
      return registered && deps.allows(globs, registered.skill) ? registered : undefined;
    },
    owners(resourceUri, globs) {
      // Decoded and traversal-checked; never match on the raw URI string.
      const target = parseSkillUri(resourceUri);
      if (target === undefined) return [];
      return deps
        .catalog()
        .byPath.filter((entry) => target.startsWith(`${entry.path}/`) && deps.allows(globs, entry.skill))
        .map((registered) => ({ registered, file: target.slice(registered.path.length + 1) }));
    },
    isBlocked: (path) => deps.isBlocked(path),
    readSource: (skillPath, file) => deps.readSource(skillPath, file),
    refreshing: () => deps.refreshing(),
  };
}

function toManifest(registered: RegisteredSkill): SkillManifest {
  const files = [...registered.files]
    .map(([path, resource]) => ({
      path,
      uri: resource.uri,
      mimeType: mimeTypeForPath(path),
      size: resource.size,
      digest: resource.digest,
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {
    skill: registered.skill,
    bundleDigest: manifestDigest(registered.files),
    files,
    totalBytes: files.reduce((sum, file) => sum + file.size, 0),
  };
}

export class SkillBundleReader {
  constructor(private readonly host: BundleHost) {}

  /** The skill's manifest, gated like `get()`. */
  manifest(uri: string, globs: readonly string[] | undefined): SkillManifest {
    return toManifest(this.require(uri, globs));
  }

  /** SKILL.md plus the manifest digest of the snapshot it was read against. */
  async readDocument(uri: string, globs: readonly string[] | undefined): Promise<SkillDocumentData> {
    const registered = this.require(uri, globs);
    const [file] = await this.readFiles(registered, [SKILL_FILE_NAME], globs);
    if (!file) throw new SkillNotFoundError(uri);
    return { skill: registered.skill, bundleDigest: manifestDigest(registered.files), bytes: file.bytes };
  }

  /** One file named by a resource URI from a visible skill's manifest. */
  async readResource(
    resourceUri: string,
    globs: readonly string[] | undefined,
    options: SkillResourceOptions = {},
  ): Promise<SkillResourceData> {
    const hit = this.host
      .owners(resourceUri, globs)
      .find(({ registered, file }) => registered.files.has(file) && !this.host.isBlocked(`${registered.path}/${file}`));
    if (!hit) throw new SkillNotFoundError(resourceUri);
    const entry = hit.registered.files.get(hit.file);
    if (entry) {
      options.precheck?.({
        path: hit.file,
        uri: entry.uri,
        mimeType: mimeTypeForPath(hit.file),
        size: entry.size,
        digest: entry.digest,
      });
    }
    const [file] = await this.readFiles(hit.registered, [hit.file], globs);
    if (!file) throw new SkillNotFoundError(resourceUri);
    return { skill: hit.registered.skill, bundleDigest: manifestDigest(hit.registered.files), file };
  }

  /** Every file of one skill, or an error; never a subset or a mixture of versions. */
  async readBundle(
    uri: string,
    globs: readonly string[] | undefined,
    options: SkillBundleOptions = {},
  ): Promise<SkillBundleData> {
    const registered = this.require(uri, globs);
    const manifest = toManifest(registered);
    // A nested skill the scanner held back is still listed in this manifest, so
    // a complete bundle cannot be served without leaking it; refuse instead of
    // returning a subset that would not match `bundleDigest`.
    if (manifest.files.some((file) => this.host.isBlocked(`${registered.path}/${file.path}`))) {
      throw new SkillBundleUnavailableError(uri);
    }
    options.precheck?.(manifest);
    const files = await this.readFiles(
      registered,
      manifest.files.map((file) => file.path),
      globs,
    );
    return { skill: registered.skill, bundleDigest: manifest.bundleDigest, files, totalBytes: manifest.totalBytes };
  }

  private require(uri: string, globs: readonly string[] | undefined): RegisteredSkill {
    const registered = this.host.lookup(uri, globs);
    if (!registered) throw new SkillNotFoundError(uri);
    return registered;
  }

  /**
   * Read and verify files of one snapshot, then re-validate it against the
   * live catalog. Any failure while the catalog moved is reported as a change,
   * not as corruption, because the source may already hold the next version.
   */
  private async readFiles(
    registered: RegisteredSkill,
    paths: readonly string[],
    globs: readonly string[] | undefined,
  ): Promise<SkillFileContent[]> {
    const uri = registered.skill.uri;
    const digest = manifestDigest(registered.files);
    const out: SkillFileContent[] = [];
    try {
      for (const path of paths) {
        const resource = registered.files.get(path);
        if (!resource) throw new SkillNotFoundError(uri);
        let bytes: Uint8Array;
        try {
          bytes = await this.host.readSource(registered.path, path);
        } catch {
          throw new SkillNotFoundError(resource.uri);
        }
        verifyResourceBytes(resource, bytes);
        out.push({ path, uri: resource.uri, mimeType: mimeTypeForPath(path), size: resource.size, digest: resource.digest, bytes });
      }
    } catch (error) {
      if (error instanceof SkillError && (this.host.refreshing() || this.moved(uri, digest, globs))) {
        throw new SkillChangedError(uri);
      }
      throw error;
    }
    if (this.moved(uri, digest, globs)) throw new SkillChangedError(uri);
    // The scanner may have held a nested skill back while we were reading.
    if (paths.some((path) => this.host.isBlocked(`${registered.path}/${path}`))) throw new SkillChangedError(uri);
    return out;
  }

  /** True when the live catalog no longer serves this exact content to this caller. */
  private moved(uri: string, digest: string, globs: readonly string[] | undefined): boolean {
    const live = this.host.lookup(uri, globs);
    return live === undefined || manifestDigest(live.files) !== digest;
  }
}
