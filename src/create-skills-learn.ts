// Composition-root supplier for the skill__learn tool (ADR 0015 slice 2). It
// decides whether a learner is wired at all and pins it to `skills.learn.dir`,
// the only root it may write to. Learning is off unless the learn dir is set,
// skills are enabled and the scanner can hold a draft for review.

import { promises as fs } from 'node:fs';
import type { SkillsConfig } from './config/schema.js';
import { createFsBundleWriter } from './services/skills/adapters/fs/upload.js';
import {
  createSkillLearner,
  type LearnAuditEvent,
  type LearnRegistryPort,
  type SkillLearner,
} from './services/skills/learn.js';
import type { SkillReviewStore } from './services/skills/review.js';
import type { ScanRulesSource } from './services/skills/scan-policy/provider.js';

export interface SkillsLearnDeps {
  readonly skills: Pick<SkillsConfig, 'enabled' | 'dirs' | 'scan' | 'learn'>;
  readonly registry: LearnRegistryPort | undefined;
  readonly reviews: SkillReviewStore | undefined;
  readonly audit: (event: LearnAuditEvent) => void;
  /** Effective scan rules (shipped plus operator policy); defaults to the shipped rules. */
  readonly rules?: ScanRulesSource;
}

/** Draft directories only: the writer's `.staging` and other dot-entries are not drafts. */
async function listDraftDirs(dir: string): Promise<readonly string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return entries.filter((entry) => !entry.name.startsWith('.') && entry.isDirectory()).map((entry) => entry.name);
}

/** The learner, or undefined when skill learning is not configured. */
export function createSkillsLearn(deps: SkillsLearnDeps): SkillLearner | undefined {
  const { skills, registry, reviews, audit, rules } = deps;
  const dir = skills.learn.dir;
  if (!skills.enabled || dir === undefined || !skills.scan.enabled) return undefined;
  if (registry === undefined || reviews === undefined) return undefined;
  return createSkillLearner({
    writer: createFsBundleWriter({ dir }),
    registry,
    reviews,
    listDrafts: () => listDraftDirs(dir),
    audit,
    rules,
  });
}
