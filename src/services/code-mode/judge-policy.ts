import { z } from 'zod';
import { createRuntimePolicyCache } from '../../common/runtime-policy-cache.js';
import type { RuntimeSettingsRepository } from '../../contracts/outbound/runtime-settings.js';

export const CODE_MODE_POLICY_KEY = 'code-mode.judge.policy';

export const CODE_MODE_POLICY_LIMITS = {
  maxCriteria: 16, maxPrompt: 1000, minTimeoutMs: 1000, maxTimeoutMs: 120_000,
  minScriptChars: 1000, maxScriptChars: 200_000, maxStaticCalls: 50,
} as const;

const limits = CODE_MODE_POLICY_LIMITS;
const prompt = z.string().min(1).max(limits.maxPrompt);

const schema = z.strictObject({
  version: z.literal(1).default(1),
  mode: z.enum(['off', 'observe', 'enforce']).optional(),
  model: z.string().trim().min(1).max(120).optional(),
  scriptPrompt: prompt.optional(),
  tracePrompt: prompt.optional(),
  criteria: z.array(z.strictObject({
    id: z.string().max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
    name: z.string().min(1).max(120), prompt,
    severity: z.enum(['low', 'medium', 'high']),
    enabled: z.boolean(),
  })).max(limits.maxCriteria).optional(),
  timeoutMs: z.number().int().min(limits.minTimeoutMs).max(limits.maxTimeoutMs).optional(),
  maxScriptChars: z.number().int().min(limits.minScriptChars).max(limits.maxScriptChars).optional(),
  maxStaticCalls: z.number().int().min(1).max(limits.maxStaticCalls).optional(),
});

export type CodeModePolicy = Readonly<z.infer<typeof schema>>;

function validate(input: unknown) {
  const result = schema.safeParse(input);
  if (!result.success) return { ok: false, errors: result.error.issues.map(i => `${i.path.join('.') || 'policy'}: invalid value`) } as const;
  const ids = result.data.criteria?.map(c => c.id) ?? [];
  if (new Set(ids).size !== ids.length) return { ok: false, errors: ['criteria: duplicate ids'] } as const;
  return { ok: true, policy: result.data as CodeModePolicy } as const;
}

async function loadPolicy(repo: Pick<RuntimeSettingsRepository, 'get'>) {
  const row = await repo.get(CODE_MODE_POLICY_KEY);
  const result = validate(row === null ? {} : JSON.parse(row.value));
  if (!result.ok) throw new Error('Invalid stored Code Mode policy');
  return { policy: result.policy, updatedAt: row?.updatedAt ?? null, updatedBy: row?.updatedBy ?? null };
}

export function createCodeModePolicyProvider(repo: Pick<RuntimeSettingsRepository, 'get'>, warn: () => void) {
  return createRuntimePolicyCache<CodeModePolicy | undefined>({
    load: async () => (await loadPolicy(repo)).policy,
    fallback: () => undefined,
    onError: warn,
  });
}

export function createCodeModePolicyStore(repo: RuntimeSettingsRepository) {
  return {
    load: () => loadPolicy(repo),
    async save(input: unknown, actor: string) {
      const result = validate(input);
      if (!result.ok) return result;
      await repo.set(CODE_MODE_POLICY_KEY, JSON.stringify(result.policy), actor, Date.now());
      return result;
    },
  };
}
