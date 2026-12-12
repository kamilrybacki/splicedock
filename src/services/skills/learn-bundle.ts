// ADR 0015 slice 2: compose a learned skill's bundle from agent-supplied fields.
//
// The agent never sends a SKILL.md or frontmatter. The server builds both from
// `name`, `description` and `body`, so a description cannot smuggle extra
// frontmatter keys, and only plain text (.md/.txt) is ever written.

import { isSafeRelativePath, isValidSkillName } from './paths.js';
import { SKILL_FILE_NAME, MAX_DESCRIPTION_LENGTH } from './types.js';
import type { BundleFile } from './upload.js';

export const LEARN_LIMITS = {
  /** Including SKILL.md. */
  maxFiles: 10,
  /** UTF-8 bytes across every file, including SKILL.md. */
  maxTotalBytes: 64 * 1024,
} as const;

export interface LearnExtraFile {
  path: string;
  content: string;
}

export interface LearnDraft {
  name: string;
  description: string;
  body: string;
  files: readonly LearnExtraFile[];
}

export interface LearnBundleFailure {
  ok: false;
  code: 'invalid_input';
  message: string;
}

export type LearnBundleResult = { ok: true; files: BundleFile[] } | LearnBundleFailure;

const ALLOWED_EXTENSIONS = ['.md', '.txt'] as const;
// C0/C1 controls, DEL, and the Unicode line/paragraph separators.
// eslint-disable-next-line no-control-regex
const DISALLOWED_DESCRIPTION_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
const encoder = new TextEncoder();

function invalid(message: string): LearnBundleFailure {
  return { ok: false, code: 'invalid_input', message };
}

function fold(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

function checkDescription(description: string): string | LearnBundleFailure {
  const trimmed = description.trim();
  if (trimmed.length === 0) return invalid('description must not be empty');
  if (trimmed.length > MAX_DESCRIPTION_LENGTH) {
    return invalid(`description must be at most ${MAX_DESCRIPTION_LENGTH} characters`);
  }
  if (DISALLOWED_DESCRIPTION_CHARS.test(trimmed)) {
    return invalid('description must be a single line without control characters');
  }
  return trimmed;
}

function checkExtraPath(path: string): string | undefined {
  if (!isSafeRelativePath(path)) return `file path "${path}" is not a safe relative path`;
  if (path.split('/').some((segment) => segment.startsWith('.'))) {
    return 'hidden files and directories are not allowed';
  }
  if (!ALLOWED_EXTENSIONS.some((ext) => path.endsWith(ext))) {
    return 'only .md and .txt files are allowed';
  }
  if (fold(path) === fold(SKILL_FILE_NAME) || fold(path).split('/').includes(fold(SKILL_FILE_NAME))) {
    return 'SKILL.md is composed by the server and cannot be supplied';
  }
  return undefined;
}

/** Rejects duplicate paths, case-folded duplicates, and a path used as both file and directory. */
function checkCollisions(paths: readonly string[]): string | undefined {
  const folded = new Set<string>();
  const directories = new Map<string, string>();
  for (const path of paths) {
    const key = fold(path);
    if (folded.has(key)) return `duplicate file path "${path}"`;
    folded.add(key);
    const segments = path.split('/');
    for (let i = 1; i < segments.length; i += 1) {
      const dir = segments.slice(0, i).join('/');
      const seen = directories.get(fold(dir));
      if (seen !== undefined && seen !== dir) return `directory "${dir}" collides with "${seen}"`;
      directories.set(fold(dir), dir);
    }
  }
  for (const key of folded) {
    if (directories.has(key)) return 'a path is used as both a file and a directory';
  }
  return undefined;
}

function checkExtras(files: readonly LearnExtraFile[]): string | undefined {
  if (files.length > LEARN_LIMITS.maxFiles - 1) {
    return `at most ${LEARN_LIMITS.maxFiles} files including SKILL.md`;
  }
  for (const file of files) {
    const problem = checkExtraPath(file.path);
    if (problem) return problem;
    if (file.content.includes('\0')) return `file "${file.path}" contains a NUL byte`;
  }
  return checkCollisions([SKILL_FILE_NAME, ...files.map((f) => f.path)]);
}

function composeSkillMd(name: string, description: string, body: string): string {
  // JSON strings are valid YAML double-quoted scalars, so the description stays one scalar.
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}`;
}

/** Validate a draft and turn it into the bundle files the writer installs. */
export function composeLearnBundle(draft: LearnDraft): LearnBundleResult {
  if (!isValidSkillName(draft.name)) return invalid('name must be 1-64 lowercase letters, digits and single hyphens');
  const description = checkDescription(draft.description);
  if (typeof description !== 'string') return description;
  if (draft.body.trim().length === 0) return invalid('body must not be empty');
  if (draft.body.includes('\0')) return invalid('body contains a NUL byte');
  const extraProblem = checkExtras(draft.files);
  if (extraProblem) return invalid(extraProblem);

  const files: BundleFile[] = [
    { path: SKILL_FILE_NAME, bytes: encoder.encode(composeSkillMd(draft.name, description, draft.body)) },
    ...draft.files.map((f) => ({ path: f.path, bytes: encoder.encode(f.content) })),
  ];
  const total = files.reduce((sum, f) => sum + f.bytes.byteLength, 0);
  if (total > LEARN_LIMITS.maxTotalBytes) {
    return invalid(`bundle is ${total} bytes; the limit is ${LEARN_LIMITS.maxTotalBytes}`);
  }
  return { ok: true, files };
}
