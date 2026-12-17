// Composition root: the admin panel's view of the skill-scan policy. Composes the stored policy with the
// shipped-rule catalog, the exempt paths from the last registry refresh and the judge's status (never its key).
// A saved change invalidates this replica's cache and tells the others to rescan via the 'skills' bus kind.

import { logger } from './common/logger.js';
import { BUILTIN_CATALOG, FIXED_CHECKS } from './services/skills/scan-policy/catalog.js';
import type { ScanPolicyStore } from './services/skills/scan-policy/provider.js';
import type { ScanPolicyView, ScanPolicyWebPort } from './services/admin/adapters/fastify/web/types.js';

export interface ScanPolicyPortDeps {
  readonly store: ScanPolicyStore;
  readonly provider: { invalidate(): void };
  readonly publish: (kind: 'skills') => Promise<unknown>;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The per-call judge resolver; only its presence is read, never its key. */
  readonly judge: () => Promise<unknown>;
  readonly exemptedPaths: () => readonly string[];
}

async function judgeStatus(d: ScanPolicyPortDeps): Promise<ScanPolicyView['judge']> {
  const sharedBy = ['skills', 'mcp', 'code-mode'] as const;
  const configured = await d.judge().then((c) => c !== undefined, () => false);
  if (!configured) return { configured: false, source: 'none', sharedBy };
  const envSet = Boolean(d.env.SPLICEDOCK_SKILLS_JUDGE_MODEL?.trim() && d.env.SPLICEDOCK_SKILLS_JUDGE_BASE_URL?.trim());
  return { configured: true, source: envSet ? 'env' : 'panel', sharedBy };
}

export function createScanPolicyPort(d: ScanPolicyPortDeps): ScanPolicyWebPort {
  const applied = async (): Promise<void> => {
    d.provider.invalidate();
    try {
      await d.publish('skills');
    } catch {
      // The row is stored; sibling replicas still pick it up when their 5 s cache expires.
      logger.warn('skill scan policy changed; could not notify other replicas');
    }
  };
  return {
    async get() {
      const [loaded, judge] = await Promise.all([d.store.load(), judgeStatus(d)]);
      return {
        policy: loaded.policy,
        builtins: BUILTIN_CATALOG,
        fixedChecks: FIXED_CHECKS,
        exemptedPaths: [...d.exemptedPaths()],
        judge,
        updatedAt: loaded.updatedAt,
        updatedBy: loaded.updatedBy,
      };
    },
    async save(input, actor) {
      const result = await d.store.save(input, actor);
      if (!result.ok) return { ok: false, errors: result.errors };
      await applied();
      return { ok: true };
    },
    async reset() {
      await d.store.reset();
      await applied();
    },
  };
}
