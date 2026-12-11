// Pure path/URI helpers for the skills core. No filesystem access: the adapter
// owns walking directories, the core only validates and addresses what it gets.

import { extname } from 'node:path';
import {
  MAX_SKILL_NAME_LENGTH,
  SKILL_FILE_NAME,
  SKILL_URI_PREFIX,
  type SkillSourceDirEntry,
} from './types.js';

const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Agent Skills naming rules: 1-64 lowercase alphanumerics with single hyphens. */
export function isValidSkillName(name: string): boolean {
  return name.length >= 1 && name.length <= MAX_SKILL_NAME_LENGTH && SKILL_NAME_PATTERN.test(name);
}

function isSafeSegment(segment: string): boolean {
  return (
    segment.length > 0 &&
    segment !== '.' &&
    segment !== '..' &&
    !segment.includes('\0') &&
    !segment.includes('/') &&
    !segment.includes('\\')
  );
}

/** A `/`-separated relative path with no empty, `.` or `..` segments. */
export function isSafeRelativePath(path: string): boolean {
  if (typeof path !== 'string' || path.length === 0) return false;
  if (path.startsWith('/') || path.endsWith('/')) return false;
  if (path.includes('\0') || path.includes('\\')) return false;
  return path.split('/').every(isSafeSegment);
}

/** `''` (the skill root) or a safe relative path. */
export function isSafeDirectoryPath(path: string): boolean {
  return path === '' || isSafeRelativePath(path);
}

/** A single path segment a directory listing may contain. */
export function isSafeChildName(name: string): boolean {
  return typeof name === 'string' && isSafeSegment(name);
}

function encodePath(path: string): string {
  return path.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

/** URI of a skill's directory, with no trailing slash. */
export function skillRootUri(skillPath: string): string {
  return `${SKILL_URI_PREFIX}${encodePath(skillPath)}`;
}

/** URI of a file inside a skill; defaults to its SKILL.md. */
export function skillUri(skillPath: string, filePath: string = SKILL_FILE_NAME): string {
  return `${SKILL_URI_PREFIX}${encodePath(skillPath)}/${encodePath(filePath)}`;
}

/** URI of a subdirectory inside a skill; `dirPath === ''` yields the skill root. */
export function directoryUri(skillPath: string, dirPath: string): string {
  return dirPath === '' ? skillRootUri(skillPath) : `${skillRootUri(skillPath)}/${encodePath(dirPath)}`;
}

/**
 * Decode a `skill://` URI to its raw `/`-separated path, or `undefined` when it
 * is not a skill URI or contains traversal, a trailing slash or a NUL. Percent
 * encodings are decoded before the segment check, so `%2e%2e` cannot smuggle
 * `..` past it.
 */
export function parseSkillUri(uri: string): string | undefined {
  if (typeof uri !== 'string' || !uri.startsWith(SKILL_URI_PREFIX)) return undefined;
  const raw = uri.slice(SKILL_URI_PREFIX.length);
  if (raw.length === 0 || raw.includes('\0') || raw.includes('\\')) return undefined;

  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return undefined;
  }
  if (decoded.startsWith('/') || decoded.endsWith('/')) return undefined;

  const segments = decoded.split('/');
  if (!segments.every(isSafeSegment)) return undefined;
  return segments.join('/');
}

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.toml': 'application/toml',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.ts': 'text/typescript',
  '.py': 'text/x-python',
  '.sh': 'application/x-sh',
  '.bash': 'application/x-sh',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.xml': 'application/xml',
  '.csv': 'text/csv',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
};

/** MIME type for a skill file, derived from its extension. */
export function mimeTypeForPath(filePath: string): string {
  return MIME_BY_EXTENSION[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/** Whether a source child is well-formed enough to surface in a listing. */
export function isUsableDirectoryChild(child: SkillSourceDirEntry): boolean {
  return isSafeChildName(child.name) && (child.kind === 'file' || child.kind === 'directory');
}
