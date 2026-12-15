// Upload of a skill bundle from the admin WebUI (core, pure).
//
// Everything is validated on the in-memory bundle BEFORE the writer port is
// touched: names and paths, strict base64, sizes from the encoded length, the
// SKILL.md frontmatter, then the content scanner as a pre-write gate (a
// `dangerous` bundle is refused, a `suspicious` one is written and held by the
// registry for review). Without an active scanner/review flow nothing could hold
// a suspicious bundle, so any non-clean verdict is refused. A name the registry
// already knows from another root is refused too: a second copy would displace
// or be displaced by it. The writer owns the atomic placement on disk; the
// registry's post-refresh state stays authoritative.

import { createHash } from 'node:crypto';
import { buildSkill } from './build.js';
import { isSafeRelativePath, isValidSkillName } from './paths.js';
import { aggregateDigest, scanSkill, type Finding, type Verdict } from './scan/index.js';
import { defaultRulesSource, type ScanRulesSource } from './scan-policy/provider.js';
import { SKILL_FILE_NAME, type SkillRejection } from './types.js';

export interface UploadFileInput {
  path: string;
  b64: string;
}

export interface SkillUploadRequest {
  name: string;
  replace: boolean;
  files: readonly UploadFileInput[];
}

export interface BundleFile {
  path: string;
  bytes: Uint8Array;
}

export interface BundleCommit {
  name: string;
  replace: boolean;
  files: readonly BundleFile[];
}

/** Places a validated bundle under the upload root. The rename is the collision guard. */
export interface SkillBundleWriter {
  commit(request: BundleCommit): Promise<void>;
  /** Whether `name` is already present in THIS writer's root (not any other skill root). */
  exists(name: string): Promise<boolean>;
}

export type SkillUploadErrorKind = 'exists' | 'read-only' | 'io';

/** Thrown by writers; carries no filesystem detail. */
export class SkillUploadError extends Error {
  constructor(readonly kind: SkillUploadErrorKind) {
    super(kind);
    this.name = 'SkillUploadError';
  }
}

/** The slice of the registry an upload needs. */
export interface UploadRegistryPort {
  refresh(): Promise<unknown>;
  catalog(): readonly { path: string; digest: string }[];
  readonly rejections: readonly SkillRejection[];
}

export interface UploadLimits {
  maxFiles: number;
  maxTotalBytes: number;
}

export interface SkillUploaderDeps {
  writer: SkillBundleWriter;
  registry: UploadRegistryPort;
  parseFrontmatter: (source: string) => unknown;
  limits: UploadLimits;
  /** True when the scanner and review flow are active, i.e. a suspicious bundle is held, not served. */
  scanActive: boolean;
  /** Effective scan rules (shipped plus operator policy); defaults to the shipped rules. */
  rules?: ScanRulesSource;
}

export type SkillUploadState = 'served' | 'pending_review' | 'blocked' | 'rejected' | 'unknown';

export interface SkillUploadSuccess {
  ok: true;
  name: string;
  digest: string;
  /** Scanner verdict on the uploaded bytes (pre-write). */
  verdict: Verdict;
  /** What the registry did with it after the refresh. */
  state: SkillUploadState;
  reason?: string;
  message?: string;
  refreshFailed?: true;
}

export interface SkillUploadFailure {
  ok: false;
  status: 400 | 409 | 422 | 500 | 503;
  code: string;
  message: string;
  findings?: Finding[];
}

export type SkillUploadResult = SkillUploadSuccess | SkillUploadFailure;
export type SkillUploader = (request: SkillUploadRequest) => Promise<SkillUploadResult>;

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;
/** Generous per-file JSON overhead: keys, quotes and a path of a few hundred characters. */
const PER_FILE_JSON_OVERHEAD = 600;
const BODY_SLACK = 4096;
const READ_ONLY_MESSAGE = 'skills directory is read-only; enable a writable mount';

/** Fastify `bodyLimit` for the upload route: base64 is 4/3 of the payload, plus JSON framing. */
export function uploadBodyLimit(limits: UploadLimits): number {
  return Math.ceil(limits.maxTotalBytes / 3) * 4 + limits.maxFiles * PER_FILE_JSON_OVERHEAD + BODY_SLACK;
}

function fail(
  status: SkillUploadFailure['status'],
  code: string,
  message: string,
  findings?: Finding[],
): SkillUploadFailure {
  return findings ? { ok: false, status, code, message, findings } : { ok: false, status, code, message };
}

function decodedLength(value: string): number {
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

function hasPathConflict(paths: ReadonlySet<string>): string | undefined {
  for (const path of paths) {
    const segments = path.split('/');
    for (let i = 1; i < segments.length; i += 1) {
      if (paths.has(segments.slice(0, i).join('/'))) return path;
    }
  }
  return undefined;
}

function checkShape(request: SkillUploadRequest, limits: UploadLimits): SkillUploadFailure | undefined {
  if (!isValidSkillName(request.name)) {
    return fail(400, 'invalid_name', 'name must be 1-64 lowercase letters, digits and single hyphens');
  }
  if (request.files.length > limits.maxFiles) {
    return fail(400, 'too_many_files', `bundle has ${request.files.length} files (max ${limits.maxFiles})`);
  }
  const seen = new Set<string>();
  for (const file of request.files) {
    if (!isSafeRelativePath(file.path)) return fail(400, 'invalid_path', 'a file path is not a safe relative path');
    if (seen.has(file.path)) return fail(400, 'duplicate_path', `duplicate file path: ${file.path}`);
    seen.add(file.path);
  }
  if (hasPathConflict(seen) !== undefined) {
    return fail(400, 'path_conflict', 'a path is used as both a file and a directory');
  }
  if (!seen.has(SKILL_FILE_NAME)) {
    return fail(400, 'missing_skill_md', 'the bundle needs a top-level SKILL.md');
  }
  return checkFoldedCollisions(seen);
}

/**
 * Case-insensitive and normalising filesystems (macOS, Windows, some NFS exports)
 * would merge paths that differ only by case or Unicode form. Refuse such bundles
 * instead of letting the on-disk result depend on the host.
 */
function checkFoldedCollisions(paths: ReadonlySet<string>): SkillUploadFailure | undefined {
  const folded = new Set<string>();
  for (const path of paths) {
    const key = path.normalize('NFC').toLowerCase();
    if (folded.has(key)) {
      return fail(422, 'path_collision', 'two paths differ only by letter case or Unicode form');
    }
    folded.add(key);
  }
  if (hasPathConflict(folded) !== undefined) {
    return fail(422, 'path_collision', 'a path is used as both a file and a directory once letter case and Unicode form are ignored');
  }
  return undefined;
}

/** Decode every file, checking the alphabet and the size budget before allocating. */
function decodeFiles(
  files: readonly UploadFileInput[],
  limits: UploadLimits,
): { ok: true; files: BundleFile[] } | { ok: false; failure: SkillUploadFailure } {
  let total = 0;
  const decoded: BundleFile[] = [];
  for (const file of files) {
    if (typeof file.b64 !== 'string' || !BASE64_PATTERN.test(file.b64) || file.b64.length % 4 !== 0) {
      return { ok: false, failure: fail(400, 'invalid_base64', `file content is not valid base64: ${file.path}`) };
    }
    total += decodedLength(file.b64);
    if (total > limits.maxTotalBytes) {
      return { ok: false, failure: fail(400, 'too_large', `bundle exceeds ${limits.maxTotalBytes} bytes`) };
    }
    // Decode once; a canonical string round-trips exactly, anything else is stray bits.
    const bytes = Buffer.from(file.b64, 'base64');
    if (bytes.toString('base64') !== file.b64) {
      return { ok: false, failure: fail(400, 'invalid_base64', `file content is not valid base64: ${file.path}`) };
    }
    decoded.push({ path: file.path, bytes });
  }
  return { ok: true, files: decoded };
}

function sha256(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

function outcomeOf(
  registry: UploadRegistryPort,
  name: string,
): Pick<SkillUploadSuccess, 'state' | 'reason' | 'message'> & { digest?: string } {
  const served = registry.catalog().find((entry) => entry.path === name);
  if (served) return { state: 'served', digest: served.digest };
  const held = registry.rejections.find((entry) => entry.path === name);
  if (!held) return { state: 'unknown' };
  if (held.reason === 'pending_review') return { state: 'pending_review', reason: held.reason, message: held.message };
  if (held.reason === 'blocked') return { state: 'blocked', reason: held.reason, message: held.message };
  return { state: 'rejected', reason: held.reason, message: held.message };
}

function mapWriteError(error: unknown): SkillUploadFailure {
  if (error instanceof SkillUploadError) {
    if (error.kind === 'exists') return fail(409, 'exists', 'a skill with this name already exists; enable replace to overwrite it');
    if (error.kind === 'read-only') return fail(503, 'read_only', READ_ONLY_MESSAGE);
  }
  return fail(500, 'write_failed', 'writing the skill failed; see the gateway logs');
}

async function refreshAndReport(
  deps: SkillUploaderDeps,
  name: string,
  bundleDigest: string,
  verdict: Verdict,
): Promise<SkillUploadSuccess> {
  let refreshFailed = false;
  try {
    await deps.registry.refresh();
  } catch {
    refreshFailed = true;
  }
  let outcome: ReturnType<typeof outcomeOf> = { state: 'unknown' };
  if (!refreshFailed) {
    try {
      outcome = outcomeOf(deps.registry, name);
    } catch {
      outcome = { state: 'unknown' };
    }
  }
  const { digest, ...state } = outcome;
  return {
    ok: true,
    name,
    digest: digest ?? bundleDigest,
    verdict,
    ...state,
    ...(refreshFailed ? { refreshFailed: true as const } : {}),
  };
}

/** Names the registry already holds (served or rejected). Unreadable registry state counts as unknown. */
function isKnownToRegistry(registry: UploadRegistryPort, name: string): boolean {
  try {
    return registry.catalog().some((entry) => entry.path === name)
      || registry.rejections.some((entry) => entry.path === name);
  } catch {
    return false;
  }
}

/**
 * Refuse a name served from a root other than the upload root (a second copy would
 * displace or be displaced by it), and an existing upload-root name without `replace`.
 */
async function checkNameFree(deps: SkillUploaderDeps, request: SkillUploadRequest): Promise<SkillUploadFailure | undefined> {
  if (!isKnownToRegistry(deps.registry, request.name)) return undefined;
  try {
    if (!(await deps.writer.exists(request.name))) {
      return fail(
        409,
        'exists-elsewhere',
        'a skill with this name is already served from another skills directory; it cannot be uploaded or replaced here',
      );
    }
  } catch (error: unknown) {
    return mapWriteError(error);
  }
  return request.replace ? undefined : mapWriteError(new SkillUploadError('exists'));
}

type Prepared =
  | { ok: true; files: BundleFile[]; digests: { path: string; digest: string }[]; verdict: Verdict }
  | { ok: false; failure: SkillUploadFailure };

/** Validate, decode, build and scan the bundle in memory; nothing here touches the writer. */
async function prepare(deps: SkillUploaderDeps, request: SkillUploadRequest): Promise<Prepared> {
  const shape = checkShape(request, deps.limits);
  if (shape) return { ok: false, failure: shape };
  const decoded = decodeFiles(request.files, deps.limits);
  if (!decoded.ok) return decoded;

  const files = decoded.files;
  const skillMd = files.find((file) => file.path === SKILL_FILE_NAME);
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(skillMd?.bytes ?? new Uint8Array());
  const digests = files.map((file) => ({ path: file.path, digest: sha256(file.bytes) }));
  const built = buildSkill(
    {
      path: request.name,
      frontmatter: deps.parseFrontmatter(text),
      files: files.map((file, i) => ({ path: file.path, digest: digests[i]?.digest ?? '', size: file.bytes.length })),
    },
    deps.limits,
  );
  if (!built.ok) return { ok: false, failure: fail(400, 'invalid_skill', built.rejection.message) };

  const scan = scanSkill(files, await (deps.rules ?? defaultRulesSource)(), { frontmatter: built.value.skill.frontmatter });
  if (scan.verdict === 'dangerous') {
    return { ok: false, failure: fail(422, 'dangerous', 'the scanner refused this bundle; nothing was written', scan.findings) };
  }
  if (!deps.scanActive && scan.verdict !== 'clean') {
    return {
      ok: false,
      failure: fail(
        422,
        'scan_required',
        'the content scanner is disabled, so a bundle with scanner findings cannot be held for review; nothing was written',
        scan.findings,
      ),
    };
  }
  return { ok: true, files, digests, verdict: scan.verdict };
}

/** Build the upload use case over a writer port and the registry. */
export function createSkillUploader(deps: SkillUploaderDeps): SkillUploader {
  return async (request) => {
    const prepared = await prepare(deps, request);
    if (!prepared.ok) return prepared.failure;
    const taken = await checkNameFree(deps, request);
    if (taken) return taken;

    try {
      await deps.writer.commit({ name: request.name, replace: request.replace, files: prepared.files });
    } catch (error: unknown) {
      return mapWriteError(error);
    }
    return refreshAndReport(deps, request.name, aggregateDigest(prepared.digests), prepared.verdict);
  };
}
