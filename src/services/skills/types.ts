// Types for the skills service (SEP-2640, the MCP Skills extension).
//
// A skill is a directory under the operator's skills namespace with a SKILL.md
// at its root. The registry serves each skill as `skill://<path>/SKILL.md`
// plus every supporting file under the same directory, gated per profile.

import { z } from 'zod';

export const DEFAULT_MAX_FILES = 512;
export const DEFAULT_MAX_TOTAL_BYTES = 16 * 1024 * 1024;
export const DEFAULT_TTL_MS = 300_000;
export const DEFAULT_PAGE_SIZE = 100;

export const SKILL_FILE_NAME = 'SKILL.md';
export const SKILL_URI_PREFIX = 'skill://';
export const MAX_SKILL_NAME_LENGTH = 64;
export const MAX_DESCRIPTION_LENGTH = 1024;

/** `sha256:` followed by 64 lowercase hex characters. */
export const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

/**
 * `_meta` key the registry adds only when two skills share a frontmatter name,
 * carrying the full path so hosts can tell them apart. The skill `uri` remains
 * the identity; the label is presentation only.
 */
export const SKILL_DISPLAY_NAME_META = 'io.modelcontextprotocol.skills/displayName';

/**
 * Which configured root a skill came from. `import` and `learn` are the agent
 * authored roots (ADR 0015); everything else is `operator`.
 */
export type SkillOrigin = 'operator' | 'import' | 'learn';

/** The required part of a SKILL.md frontmatter; every other key passes through. */
export const skillFrontmatterSchema = z
  .object({
    name: z.string(),
    description: z.string(),
  })
  .passthrough();

export type SkillFrontmatter = z.infer<typeof skillFrontmatterSchema>;

/** One file of a skill with its content hash and byte length. */
export interface SkillResource {
  /** Resource URI, e.g. `skill://refunds/references/a.md`. */
  uri: string;
  /** `sha256:<64 lowercase hex>` of the file's raw bytes. */
  digest: string;
  /** Length in bytes of the file's raw content (what `digest` covers). */
  size: number;
}

/** A skill entry as returned by `skills/list` and `skills/get` (SEP-2640). */
export interface Skill {
  /** URI of the skill's SKILL.md. */
  uri: string;
  /** SKILL.md frontmatter, verbatim (name and description are always present). */
  frontmatter: SkillFrontmatter;
  /** Complete manifest: SKILL.md and every supporting file. */
  resources: SkillResource[];
  _meta?: Record<string, unknown>;
}

/** SEP-2640 calls a list/get item a skill entry; the shape is the same. */
export type SkillEntry = Skill;

/** One file reported by a SkillSource scan. */
export interface SkillSourceFile {
  /** Path relative to the skill root, `/`-separated, e.g. `references/a.md`. */
  path: string;
  /** `sha256:<64 lowercase hex>` of the file's raw bytes. */
  digest: string;
  /** Length in bytes of the file's raw content. */
  size: number;
}

/**
 * A skill discovered by a SkillSource. The registry validates it (name rules,
 * URI segment, limits, resource shape) before serving it.
 */
export interface SkillSourceEntry {
  /** Skill directory path in the namespace, e.g. `acme/billing/refunds`. */
  path: string;
  /**
   * Where the skill was loaded from (ADR 0015). Set only by the source adapter,
   * from the configured root; absent means `operator`. Never read from content.
   */
  origin?: SkillOrigin;
  /**
   * Set only by a source adapter that proxies a third-party MCP server's
   * skills (ADR 0019): such content is served, but never described or linked
   * by discovery hints. Never read from content.
   */
  thirdParty?: true;
  /** Parsed SKILL.md frontmatter, unvalidated; the registry checks it. */
  frontmatter: unknown;
  /** Every file in the skill, SKILL.md included. */
  files: readonly SkillSourceFile[];
}

/** A direct child reported by SkillSource.listDir. */
export interface SkillSourceDirEntry {
  /** Single path segment, no `/`. */
  name: string;
  kind: 'file' | 'directory';
}

export interface SkillSourceScanOptions {
  /** Ask no server again. What each of them answered last counts, also when that came late. */
  readonly collect?: boolean;
}

/**
 * Port implemented by an adapter (the filesystem adapter in production, fakes
 * in tests). The core never touches the filesystem itself.
 */
export interface SkillSource {
  /** Enumerate every skill directory under the configured roots. */
  scan(options?: SkillSourceScanOptions): Promise<readonly SkillSourceEntry[]>;
  /** Read one file under a skill root; `filePath` is relative to that root. */
  readFile(skillPath: string, filePath: string): Promise<Uint8Array>;
  /** List the direct children of a directory; `dirPath` is `''` for the root. */
  listDir(skillPath: string, dirPath: string): Promise<readonly SkillSourceDirEntry[]>;
}

export type SkillRejectionReason =
  | 'invalid-path'
  | 'invalid-frontmatter'
  | 'invalid-name'
  | 'invalid-description'
  | 'name-mismatch'
  | 'invalid-file'
  | 'invalid-digest'
  | 'invalid-size'
  | 'duplicate-file'
  | 'missing-skill-md'
  | 'duplicate-uri'
  | 'too-many-files'
  | 'too-large'
  | 'unreadable'
  | 'blocked'
  | 'pending_review';

/** A skill the registry refused to serve, with enough detail to log it. */
export interface SkillRejection {
  path: string;
  uri?: string;
  reason: SkillRejectionReason;
  message: string;
  /** Digest over all files, when the scanner held or blocked this content. */
  digest?: string;
  fileCount?: number;
  byteCount?: number;
}

export interface SkillListPage {
  skills: Skill[];
  nextCursor?: string;
}

/** A child resource returned by `resources/directory/read`. */
export interface SkillDirectoryResource {
  uri: string;
  name: string;
  mimeType: string;
}

export interface SkillDirectoryPage {
  resources: SkillDirectoryResource[];
  nextCursor?: string;
}

export interface SkillFileData {
  bytes: Uint8Array;
  mimeType: string;
}

/** Base class for every typed error the skills core throws. */
export class SkillError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/**
 * Unknown skill or resource, or a skill the caller's profile may not see. The
 * same error covers both so an unpermitted caller learns nothing about skills
 * served to other profiles.
 */
export class SkillNotFoundError extends SkillError {
  constructor(readonly uri: string, message = `unknown skill or resource: ${uri}`) {
    super(message);
  }
}

/** Content read did not match the manifest's size or digest. */
export class SkillIntegrityError extends SkillError {
  constructor(readonly uri: string, message: string) {
    super(message);
  }
}

/** Pagination cursor is malformed or out of range. */
export class SkillInvalidCursorError extends SkillError {
  constructor(readonly cursor: string, message = `invalid cursor: ${cursor}`) {
    super(message);
  }
}

/** `refresh()` has not completed, so the registry has no catalog yet. */
export class SkillRegistryNotReadyError extends SkillError {
  constructor(message = 'skills registry has not been refreshed') {
    super(message);
  }
}

/**
 * The skill changed (or was withdrawn, blocked or un-gated) while a multi-step
 * read was running. Nothing is returned: a caller retries against the new state
 * instead of ever receiving a partial or mixed bundle.
 */
export class SkillChangedError extends SkillError {
  constructor(
    readonly uri: string,
    message = `skill changed while it was being read: ${uri}; retry the call`,
  ) {
    super(message);
  }
}

/** A tool response would exceed its size limit once encoded for transport. */
export class SkillResponseTooLargeError extends SkillError {
  constructor(
    readonly uri: string,
    readonly encodedBytes: number,
    readonly limitBytes: number,
    message: string,
  ) {
    super(message);
  }
}

/** A whole-skill bundle cannot be served in full (it contains scanner-held files). */
export class SkillBundleUnavailableError extends SkillError {
  constructor(
    readonly uri: string,
    message = `bundle unavailable for ${uri}: part of this skill is held back by the scanner; read files one by one`,
  ) {
    super(message);
  }
}
