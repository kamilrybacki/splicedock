// Composition-root supplier behind POST /admin/skills/withdraw. Gated exactly
// like upload (same switch, same writable root): withdrawing is the inverse
// write, so it is available only where uploading is.

import type { SkillsWithdrawPort } from './services/admin/adapters/fastify/web/types.js';
import type { SkillsConfig } from './config/schema.js';
import { createFsWithdrawStore } from './services/skills/adapters/fs/withdraw.js';
import { createSkillWithdrawer, type WithdrawRegistryPort } from './services/skills/withdraw.js';

export interface SkillsWithdrawDeps {
  readonly skills: Pick<SkillsConfig, 'enabled' | 'dirs' | 'upload'>;
  readonly registry: WithdrawRegistryPort | undefined;
}

/** The withdraw port, or undefined when skills/upload is disabled or there is no registry. */
export function createSkillsWithdraw(deps: SkillsWithdrawDeps): SkillsWithdrawPort | undefined {
  const { skills, registry } = deps;
  if (!skills.enabled || !skills.upload.enabled || registry === undefined) return undefined;
  const dir = skills.upload.dir ?? skills.dirs[0];
  if (dir === undefined) return undefined;
  return createSkillWithdrawer({ store: createFsWithdrawStore({ dir }), registry });
}
