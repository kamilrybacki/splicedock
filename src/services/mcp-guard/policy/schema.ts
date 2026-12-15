import { z } from 'zod';
import { patternRejection } from '../../../common/regex-safety.js';
import { BUILTIN_CATALOG, INSTRUCTION_PATTERNS } from './catalog.js';
import { LIMITS, type McpGuardPolicy } from './types.js';

const slug = z.string().max(LIMITS.maxId).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);
const weight = z.number().int().min(0).max(LIMITS.maxWeight);
const effect = z.enum(['review', 'weight']);
const override = z.strictObject({ enabled: z.boolean().optional(), severity: effect.optional(), weight: weight.optional() });
const toggle = z.strictObject({ enabled: z.boolean().optional() });
const scoringMap = (max: number) => z.record(slug, z.number().int().min(0).max(max))
  .refine(entries => Object.keys(entries).length <= LIMITS.maxScoringEntries, 'too many scoring entries');

const custom = z.strictObject({
  id: slug.refine(id => id.startsWith('custom-'), 'expected custom-<slug>'),
  description: z.string().max(LIMITS.maxDescription),
  pattern: z.string().min(1).max(LIMITS.maxPattern),
  flags: z.string().max(4),
  scope: z.enum(['any', 'name', 'description', 'schema']),
  category: slug,
  effect,
  weight: weight.optional(),
  enabled: z.boolean(),
});

const schema = z.strictObject({
  version: z.literal(1).default(1),
  builtins: z.strictObject({
    ...Object.fromEntries(BUILTIN_CATALOG.map(({ id }) => [id, override.optional()])),
    ...Object.fromEntries(INSTRUCTION_PATTERNS.map(({ id }) => [id, toggle.optional()])),
  }).optional(),
  custom: z.array(custom).max(LIMITS.maxCustomRules).optional(),
  scoring: z.strictObject({
    reviewThreshold: z.number().int().min(1).max(LIMITS.maxScore).optional(),
    weights: scoringMap(LIMITS.maxWeight).optional(),
    categoryCaps: scoringMap(LIMITS.maxScore).optional(),
  }).optional(),
  judge: z.strictObject({
    enabled: z.boolean(),
    required: z.boolean(),
    criteria: z.array(z.strictObject({
      id: slug,
      name: z.string().min(1).max(120),
      prompt: z.string().min(1).max(LIMITS.maxPrompt),
      severity: z.enum(['low', 'medium', 'high']),
      enabled: z.boolean(),
    })).max(LIMITS.maxCriteria),
    maxChars: z.number().int().min(LIMITS.minJudgeChars).max(LIMITS.maxJudgeChars).optional(),
    cacheTtlMs: z.number().int().min(LIMITS.minCacheTtlMs).max(LIMITS.maxCacheTtlMs).optional(),
  }).optional(),
});

type Validation = { readonly ok: true; readonly policy: McpGuardPolicy } |
  { readonly ok: false; readonly errors: readonly string[] };

const unique = (items: readonly { readonly id: string }[]) => new Set(items.map(item => item.id)).size === items.length;

export function validateMcpGuardPolicy(input: unknown): Validation {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map(issue => {
    const path = issue.path.filter((part, index) => index === 0 || typeof part === 'number');
    return `${path.join('.') || 'policy'}: invalid value`;
  }) };
  const policy = parsed.data as McpGuardPolicy;
  const errors: string[] = [];
  if (!unique(policy.custom ?? [])) errors.push('custom: duplicate ids');
  if (!unique(policy.judge?.criteria ?? [])) errors.push('judge.criteria: duplicate ids');
  if (policy.judge?.required && !policy.judge.enabled) errors.push('judge.required requires an enabled judge');
  if (policy.judge?.enabled && !policy.judge.criteria.some(c => c.enabled)) errors.push('judge.criteria: enable at least one criterion');
  for (const [i, rule] of (policy.custom ?? []).entries()) {
    const bad = patternRejection(rule.pattern, rule.flags);
    if (bad) errors.push(`custom.${i}.pattern: ${bad}`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, policy };
}
