// Reads and writes the skill-scan policy kept in runtime_settings (one JSON row,
// no migration). The provider never throws: a store outage must never turn
// into "zero rules", so it serves the last good policy, else the empty one
// (which means the built-in rules exactly as shipped).

import type { RuntimeSettingsRepository } from '../../../contracts/outbound/runtime-settings.js';
import { DEFAULT_RULES, type ScanRule } from '../scan/index.js';
import { effectiveRules } from './effective.js';
import { parseStoredPolicy, validatePolicy, type PolicyValidation } from './schema.js';
import { EMPTY_POLICY, type ScanPolicy } from './types.js';

export const SCAN_POLICY_KEY = 'skills.scan.policy';

const DEFAULT_TTL_MS = 5_000;

export interface ScanPolicyProvider {
  /** One snapshot per refresh, upload or learn `prepare`. Never rejects. */
  current(): Promise<ScanPolicy>;
  /** Drop the cache (a save here, or an invalidation from a sibling replica). */
  invalidate(): void;
}

export interface ScanPolicyProviderOptions {
  readonly repo: Pick<RuntimeSettingsRepository, 'get'>;
  readonly ttlMs?: number;
  readonly now?: () => number;
  /** Called with a short message on a read failure (never with policy content). */
  readonly onError?: (message: string) => void;
}

export function createScanPolicyProvider(options: ScanPolicyProviderOptions): ScanPolicyProvider {
  const ttl = options.ttlMs ?? DEFAULT_TTL_MS;
  const now = options.now ?? Date.now;
  let cached: { policy: ScanPolicy; at: number } | undefined;
  let lastGood: ScanPolicy = EMPTY_POLICY;
  return {
    async current() {
      if (cached !== undefined && now() - cached.at < ttl) return cached.policy;
      try {
        const row = await options.repo.get(SCAN_POLICY_KEY);
        const policy = parseStoredPolicy(row?.value ?? null);
        lastGood = policy;
        cached = { policy, at: now() };
        return policy;
      } catch (error) {
        options.onError?.(`scan policy read failed: ${error instanceof Error ? error.name : 'error'}`);
        // Fail toward the shipped rules: a built-in the operator disabled or re-rated must not stay weakened
        // during an outage. Custom rules only add checks, so the last good ones are kept; exemptions and judge are dropped.
        return { ...EMPTY_POLICY, custom: lastGood.custom };
      }
    },
    invalidate() {
      cached = undefined;
    },
  };
}

export interface LoadedScanPolicy {
  readonly policy: ScanPolicy;
  readonly updatedAt: number | null;
  readonly updatedBy: string | null;
}

export interface ScanPolicyStore {
  load(): Promise<LoadedScanPolicy>;
  /** Validates the whole policy; nothing is stored unless it is valid. */
  save(input: unknown, actor: string): Promise<PolicyValidation>;
  reset(): Promise<void>;
}

export function createScanPolicyStore(options: {
  readonly repo: RuntimeSettingsRepository;
  readonly now?: () => number;
}): ScanPolicyStore {
  const now = options.now ?? Date.now;
  return {
    async load() {
      const row = await options.repo.get(SCAN_POLICY_KEY);
      return {
        policy: parseStoredPolicy(row?.value ?? null),
        updatedAt: row?.updatedAt ?? null,
        updatedBy: row?.updatedBy ?? null,
      };
    },
    async save(input, actor) {
      const result = validatePolicy(input);
      if (!result.ok) return result;
      await options.repo.set(SCAN_POLICY_KEY, JSON.stringify(result.policy), actor, now());
      return result;
    },
    async reset() {
      await options.repo.delete(SCAN_POLICY_KEY);
    },
  };
}

/** Where the scan sites get their rules: one snapshot per call, never rejects. */
export type ScanRulesSource = () => Promise<readonly ScanRule[]>;

/** Shipped rules only; the default when no policy provider is wired. */
export const defaultRulesSource: ScanRulesSource = () => Promise.resolve(DEFAULT_RULES);

export function rulesSourceFrom(provider: ScanPolicyProvider): ScanRulesSource {
  return async () => {
    try {
      return effectiveRules(await provider.current());
    } catch {
      return DEFAULT_RULES;
    }
  };
}
