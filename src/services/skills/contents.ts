// Core of the read-only "Contents" viewer in the admin UI: list a served
// skill's files and read one as text.
//
// Operator view: no profile gating. The registry is the only reader, so the
// scanner's blocked paths and the manifest (size + digest) still apply. The
// size cap is checked against the manifest BEFORE readFile, because readFile
// loads and hashes the whole file. Messages are fixed strings: no path or
// filesystem detail reaches a client.

import { isSafeRelativePath, parseSkillUri, skillUri } from './paths.js';
import {
  SKILL_FILE_NAME,
  SkillIntegrityError,
  SkillNotFoundError,
  SkillRegistryNotReadyError,
} from './types.js';

/** Most files listed per skill; the rest are only counted. */
export const MAX_LISTED_FILES = 50;
/** Largest file the viewer will load (256 KiB). */
export const MAX_VIEW_BYTES = 256 * 1024;

export interface ContentsRegistryPort {
  get(uri: string): { resources: readonly { uri: string; size: number }[] };
  readFile(uri: string, file: string): Promise<{ bytes: Uint8Array; mimeType: string }>;
}

export interface ContentsFile {
  path: string;
  size: number;
}

type Status = 400 | 404 | 409 | 500 | 503;
export interface ContentsFailure {
  ok: false;
  status: Status;
  code: string;
  message: string;
}

export type ContentsListOutcome =
  | { ok: true; path: string; files: ContentsFile[]; more: number }
  | ContentsFailure;

export type ContentsReadOutcome =
  | { ok: true; path: string; file: string; kind: 'text'; size: number; text: string }
  | { ok: true; path: string; file: string; kind: 'binary'; size: number }
  | { ok: true; path: string; file: string; kind: 'too_large'; size: number; limit: number }
  | ContentsFailure;

export interface SkillContents {
  list(path: string): Promise<ContentsListOutcome>;
  read(path: string, file: string): Promise<ContentsReadOutcome>;
}

function fail(status: Status, code: string, message: string): ContentsFailure {
  return { ok: false, status, code, message };
}

function mapError(err: unknown): ContentsFailure {
  if (err instanceof SkillNotFoundError) return fail(404, 'not_found', 'No such skill or file.');
  if (err instanceof SkillRegistryNotReadyError) return fail(503, 'not_ready', 'Skills are not loaded yet.');
  if (err instanceof SkillIntegrityError) {
    return fail(409, 'integrity', 'The file on disk no longer matches the scanned copy. Rescan.');
  }
  return fail(500, 'read_failed', 'Could not read the skill. Check the gateway logs.');
}

/** The file path of a resource relative to its skill, undone from the encoded URI. */
function relativeFile(skillPath: string, resourceUri: string): string | undefined {
  const decoded = parseSkillUri(resourceUri);
  const prefix = `${skillPath}/`;
  return decoded !== undefined && decoded.startsWith(prefix) ? decoded.slice(prefix.length) : undefined;
}

function byListOrder(a: ContentsFile, b: ContentsFile): number {
  if (a.path === SKILL_FILE_NAME) return -1;
  if (b.path === SKILL_FILE_NAME) return 1;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function decodeText(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

export function createSkillContents(deps: { registry: ContentsRegistryPort }): SkillContents {
  const { registry } = deps;

  function files(path: string): ContentsFile[] {
    const skill = registry.get(skillUri(path));
    const out: ContentsFile[] = [];
    for (const resource of skill.resources) {
      const rel = relativeFile(path, resource.uri);
      if (rel !== undefined) out.push({ path: rel, size: resource.size });
    }
    return out.sort(byListOrder);
  }

  async function list(path: string): Promise<ContentsListOutcome> {
    if (!isSafeRelativePath(path)) return fail(400, 'invalid_path', 'Not a valid skill path.');
    try {
      const all = files(path);
      return { ok: true, path, files: all.slice(0, MAX_LISTED_FILES), more: Math.max(0, all.length - MAX_LISTED_FILES) };
    } catch (err) {
      return mapError(err);
    }
  }

  async function read(path: string, file: string): Promise<ContentsReadOutcome> {
    if (!isSafeRelativePath(path) || !isSafeRelativePath(file)) {
      return fail(400, 'invalid_path', 'Not a valid skill or file path.');
    }
    try {
      const entry = files(path).find((f) => f.path === file);
      if (entry === undefined) return fail(404, 'not_found', 'No such skill or file.');
      if (entry.size > MAX_VIEW_BYTES) {
        return { ok: true, path, file, kind: 'too_large', size: entry.size, limit: MAX_VIEW_BYTES };
      }
      const data = await registry.readFile(skillUri(path), file);
      const text = decodeText(data.bytes);
      return text === undefined
        ? { ok: true, path, file, kind: 'binary', size: data.bytes.byteLength }
        : { ok: true, path, file, kind: 'text', size: data.bytes.byteLength, text };
    } catch (err) {
      return mapError(err);
    }
  }

  return { list, read };
}
