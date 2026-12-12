// Skill origin (ADR 0015). A skill's origin is derived only from the configured
// root it was loaded from: the import root gives `import`, the learn root gives
// `learn`, anything else is `operator`. It is never read from frontmatter,
// tool arguments or file content, so an agent cannot label its own skill.
//
// Skills of agent origin never serve on a clean scan alone. They need an
// approved review row for their exact content digest, the same row ADR 0013
// already uses, so an edit after approval is held again.

import path from 'node:path';
import type { SkillReviewStatus } from './review.js';
import type { SkillOrigin, SkillRejection } from './types.js';

/** Real absolute directories of the agent-authored roots; either may be unset. */
export interface AgentRoots {
  readonly importDir?: string;
  readonly learnDir?: string;
}

/** Whether an origin is one of the agent-authored kinds. */
export function isAgentOrigin(origin: SkillOrigin): boolean {
  return origin !== 'operator';
}

function contains(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Origin of a skill directory, by where it really lives. Both arguments must be
 * real (symlink-resolved) absolute paths. Containment uses `path.relative`, so
 * `/skills/learned2` is not inside `/skills/learned`. A skill inside an agent
 * root is agent origin even when an operator root also walks over it.
 */
export function originOfPath(realSkillDir: string, roots: AgentRoots): SkillOrigin {
  if (roots.learnDir !== undefined && contains(roots.learnDir, realSkillDir)) return 'learn';
  if (roots.importDir !== undefined && contains(roots.importDir, realSkillDir)) return 'import';
  return 'operator';
}

export type AgentReviewOutcome = 'serve' | 'block' | 'review';

/**
 * What a clean agent-origin skill gets from its review row. Unlike a suspicious
 * skill it ignores `onSuspicious`: waiting for review is the normal state.
 */
export function agentReviewOutcome(status: SkillReviewStatus | undefined): AgentReviewOutcome {
  if (status === 'approved') return 'serve';
  if (status === 'rejected') return 'block';
  return 'review';
}

/** Refusal for an agent skill when scanning or review is not wired at all. */
export function unreviewableAgentRejection(path: string, uri: string): SkillRejection {
  return {
    path,
    uri,
    reason: 'pending_review',
    message: 'pending skill review: agent-authored skills need skill scanning and a review store',
  };
}
