// Composition-root supplier for POST /admin/skills/upload. Upload is off by
// default; this decides whether it is wired at all, which skills root it
// writes to, and the route's body limit. The admin layer only sees the
// structural SkillsUploadPort, never the skills service.

import type { SkillsUploadPort } from './services/admin/adapters/fastify/web/types.js';
import type { SkillsConfig } from './config/schema.js';
import { createFsBundleWriter } from './services/skills/adapters/fs/upload.js';
import { parseSkillFrontmatter } from './services/skills/adapters/fs/frontmatter.js';
import {
  createSkillUploader,
  uploadBodyLimit,
  type UploadRegistryPort,
} from './services/skills/upload.js';
import type { ScanRulesSource } from './services/skills/scan-policy/provider.js';

export interface SkillsUploadDeps {
  readonly skills: Pick<SkillsConfig, 'enabled' | 'dirs' | 'maxFiles' | 'maxTotalBytes' | 'upload' | 'scan'>;
  readonly registry: UploadRegistryPort | undefined;
  /** Effective scan rules (shipped plus operator policy); defaults to the shipped rules. */
  readonly rules?: ScanRulesSource;
}

/** The upload port, or undefined when skills/upload is disabled or there is no registry. */
export function createSkillsUpload(deps: SkillsUploadDeps): SkillsUploadPort | undefined {
  const { skills, registry, rules } = deps;
  if (!skills.enabled || !skills.upload.enabled || registry === undefined) return undefined;
  const dir = skills.upload.dir ?? skills.dirs[0];
  if (dir === undefined) return undefined;
  const limits = { maxFiles: skills.maxFiles, maxTotalBytes: skills.maxTotalBytes };
  const upload = createSkillUploader({
    writer: createFsBundleWriter({ dir }),
    registry,
    parseFrontmatter: parseSkillFrontmatter,
    limits,
    scanActive: skills.scan.enabled,
    rules,
  });
  return { bodyLimit: uploadBodyLimit(limits), limits, upload };
}
