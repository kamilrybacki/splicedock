// Operator-facing view of the served catalog: one row per served skill,
// independent of any profile gating and of MCP pagination.

import type { RegisteredSkill } from './build.js';
import { aggregateDigest } from './scan/index.js';

export interface SkillCatalogEntry {
  readonly name: string;
  readonly description: string;
  /** Skill directory path, as the review flow and `skills:` globs address it. */
  readonly path: string;
  /** `skill://<path>/SKILL.md` */
  readonly uri: string;
  /** Aggregate digest over every file: the same value a review approval carries. */
  readonly digest: string;
  readonly fileCount: number;
  readonly totalBytes: number;
}

export function toCatalogEntry(registered: RegisteredSkill): SkillCatalogEntry {
  const files = [...registered.files];
  let totalBytes = 0;
  for (const [, resource] of files) totalBytes += resource.size;
  return {
    name: registered.skill.frontmatter.name,
    description: registered.skill.frontmatter.description,
    path: registered.path,
    uri: registered.skill.uri,
    digest: aggregateDigest(files.map(([path, resource]) => ({ path, digest: resource.digest }))),
    fileCount: files.length,
    totalBytes,
  };
}
