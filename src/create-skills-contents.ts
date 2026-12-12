// Composition-root supplier for the read-only Contents viewer. Available whenever
// skills are enabled and a registry exists; it needs no write access. The admin
// layer only sees the structural SkillsContentsPort, never the skills service.

import type { SkillsContentsPort } from './services/admin/adapters/fastify/web/types.js';
import type { SkillsConfig } from './config/schema.js';
import { createSkillContents, type ContentsRegistryPort } from './services/skills/contents.js';

export interface SkillsContentsDeps {
  readonly skills: Pick<SkillsConfig, 'enabled'>;
  readonly registry: ContentsRegistryPort | undefined;
}

/** The contents port, or undefined when skills are disabled or there is no registry. */
export function createSkillsContents(deps: SkillsContentsDeps): SkillsContentsPort | undefined {
  const { skills, registry } = deps;
  if (!skills.enabled || registry === undefined) return undefined;
  return createSkillContents({ registry });
}
