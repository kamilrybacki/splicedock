// Validation and assembly for one scanned skill. Kept separate from the
// registry so the registry stays focused on access and pagination.

import {
  DIGEST_PATTERN,
  MAX_DESCRIPTION_LENGTH,
  SKILL_FILE_NAME,
  skillFrontmatterSchema,
  type Skill,
  type SkillOrigin,
  type SkillRejection,
  type SkillRejectionReason,
  type SkillResource,
  type SkillSourceEntry,
} from './types.js';
import { isSafeRelativePath, isValidSkillName, skillUri } from './paths.js';

/** A skill that passed validation, with a path-indexed view of its files. */
export interface RegisteredSkill {
  path: string;
  skill: Skill;
  files: Map<string, SkillResource>;
  /**
   * Internal only: kept off `Skill` so the served wire shape of operator skills
   * does not change. Always set from the source adapter, never from content.
   */
  origin: SkillOrigin;
  /** Internal only: proxied from a third-party upstream (adapter-set, never from content). */
  thirdParty?: boolean;
}

export type BuildResult =
  | { ok: true; value: RegisteredSkill }
  | { ok: false; rejection: SkillRejection };

export interface BuildLimits {
  /** Maximum files per skill, SKILL.md included. */
  maxFiles: number;
  /** Maximum sum of file sizes per skill. */
  maxTotalBytes: number;
}

function rejection(
  path: string,
  reason: SkillRejectionReason,
  message: string,
  counts: { fileCount?: number; byteCount?: number; uri?: string } = {},
): BuildResult {
  return { ok: false, rejection: { path, reason, message, ...counts } };
}

function zodDetail(error: { issues: Array<{ path: PropertyKey[]; message: string }> }): string {
  return error.issues.map((issue) => `${issue.path.map(String).join('.')}: ${issue.message}`).join('; ');
}

/**
 * Validate one source entry against the Agent Skills/SEP-2640 rules and build
 * its served shape. Never throws for bad data: every refusal is a rejection the
 * caller reports and skips.
 */
export function buildSkill(entry: SkillSourceEntry, limits: BuildLimits): BuildResult {
  const path = typeof entry.path === 'string' ? entry.path : '';
  if (!isSafeRelativePath(path)) {
    return rejection(path, 'invalid-path', `unsafe skill path: ${JSON.stringify(path)}`);
  }

  const parsed = skillFrontmatterSchema.safeParse(entry.frontmatter);
  if (!parsed.success) {
    return rejection(path, 'invalid-frontmatter', `invalid frontmatter: ${zodDetail(parsed.error)}`);
  }
  const frontmatter = parsed.data;
  if (!isValidSkillName(frontmatter.name)) {
    return rejection(path, 'invalid-name', `invalid skill name: ${JSON.stringify(frontmatter.name)}`);
  }
  if (frontmatter.description.length === 0 || frontmatter.description.length > MAX_DESCRIPTION_LENGTH) {
    return rejection(path, 'invalid-description', `description must be 1-${MAX_DESCRIPTION_LENGTH} characters`);
  }
  const segments = path.split('/');
  if (segments[segments.length - 1] !== frontmatter.name) {
    return rejection(
      path,
      'name-mismatch',
      `last path segment must equal frontmatter name ${JSON.stringify(frontmatter.name)}`,
    );
  }

  if (!Array.isArray(entry.files)) {
    return rejection(path, 'invalid-file', 'files must be an array');
  }

  const files = new Map<string, SkillResource>();
  let byteCount = 0;
  for (const file of entry.files) {
    if (!file || !isSafeRelativePath(file.path)) {
      return rejection(path, 'invalid-file', `unsafe skill file path: ${JSON.stringify(file?.path)}`);
    }
    if (files.has(file.path)) {
      return rejection(path, 'duplicate-file', `duplicate skill file: ${file.path}`);
    }
    if (!DIGEST_PATTERN.test(file.digest)) {
      return rejection(path, 'invalid-digest', `invalid digest for ${file.path}`);
    }
    if (!Number.isSafeInteger(file.size) || file.size < 0) {
      return rejection(path, 'invalid-size', `invalid size for ${file.path}`);
    }
    files.set(file.path, { uri: skillUri(path, file.path), digest: file.digest, size: file.size });
    byteCount += file.size;
  }

  const fileCount = files.size;
  if (!files.has(SKILL_FILE_NAME)) {
    return rejection(path, 'missing-skill-md', 'skill has no SKILL.md', { fileCount, byteCount });
  }
  if (fileCount > limits.maxFiles) {
    return rejection(path, 'too-many-files', `skill has ${fileCount} files (max ${limits.maxFiles})`, {
      fileCount,
      byteCount,
    });
  }
  if (byteCount > limits.maxTotalBytes) {
    return rejection(path, 'too-large', `skill is ${byteCount} bytes (max ${limits.maxTotalBytes})`, {
      fileCount,
      byteCount,
    });
  }

  const resources = [...files.values()].sort((a, b) => (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0));
  const skill: Skill = {
    uri: skillUri(path, SKILL_FILE_NAME),
    frontmatter,
    resources,
  };
  return { ok: true, value: { path, skill, files, origin: entry.origin ?? 'operator', ...(entry.thirdParty === true ? { thirdParty: true } : {}) } };
}
