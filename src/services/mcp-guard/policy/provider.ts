import { createRuntimePolicyCache } from '../../../common/runtime-policy-cache.js';
import type { RuntimeSettingsRepository } from '../../../contracts/outbound/runtime-settings.js';
import { canonicalize } from '../canonical.js';
import { buildDefaultPlan, type DefaultPlanOptions } from '../defaults.js';
import { buildPolicyPlan } from './effective.js';
import { validateMcpGuardPolicy } from './schema.js';
import type { McpGuardPolicy } from './types.js';

export const MCP_GUARD_POLICY_KEY = 'mcp.guard.policy';

const EMPTY_POLICY = { version: 1 } as const;

function parsePolicy(value: string | undefined): McpGuardPolicy {
  if (value === undefined) return EMPTY_POLICY;
  const result = validateMcpGuardPolicy(JSON.parse(value));
  if (!result.ok) throw new Error('Invalid stored MCP guard policy');
  return result.policy;
}

export function createMcpPolicyProvider(options: {
  readonly repo: Pick<RuntimeSettingsRepository, 'get'>;
  readonly planOptions: DefaultPlanOptions;
  readonly now?: () => number;
  readonly onError?: () => void;
}) {
  const shipped = buildDefaultPlan(options.planOptions);
  let fallback = shipped;
  const cache = createRuntimePolicyCache({
    load: async () => {
      const row = await options.repo.get(MCP_GUARD_POLICY_KEY);
      const policy = parsePolicy(row?.value);
      return {
        plan: buildPolicyPlan(policy, options.planOptions),
        fallback: policy.custom?.length ? buildPolicyPlan({ custom: policy.custom }, options.planOptions) : shipped,
      };
    },
    fallback: () => ({ plan: fallback, fallback }),
    now: options.now,
    onError: options.onError,
  });
  return {
    async current() {
      try {
        const snapshot = await cache.current();
        fallback = snapshot.fallback;
        return snapshot.plan;
      } catch {
        return fallback;
      }
    },
    invalidate: cache.invalidate,
  };
}

export function createMcpPolicyStore(repo: RuntimeSettingsRepository) {
  return {
    async load() {
      const row = await repo.get(MCP_GUARD_POLICY_KEY);
      let policy: McpGuardPolicy = EMPTY_POLICY;
      try { policy = parsePolicy(row?.value); } catch { /* The editor can replace an invalid row. */ }
      return { policy, updatedAt: row?.updatedAt ?? null, updatedBy: row?.updatedBy ?? null };
    },
    async save(input: unknown, actor: string) {
      const result = validateMcpGuardPolicy(input);
      if (!result.ok) return result;
      try {
        canonicalize(JSON.parse(JSON.stringify(result.policy)));
      } catch {
        return { ok: false as const, errors: ['policy: invalid Unicode text'] };
      }
      await repo.set(MCP_GUARD_POLICY_KEY, JSON.stringify(result.policy), actor, Date.now());
      return result;
    },
  };
}
