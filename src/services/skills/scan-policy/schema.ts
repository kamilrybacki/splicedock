// Strict validation for writes (admin API) and lenient parsing for reads (stored value).

import { z } from 'zod';
import { DEFAULT_RULES } from '../scan/index.js';
import { isSafeRelativePath } from '../paths.js';
import { patternRejection } from './regex-safety.js';
import { EMPTY_POLICY, LIMITS, POLICY_VERSION, type ScanPolicy } from './types.js';

export const BUILTIN_IDS: ReadonlySet<string> = new Set(DEFAULT_RULES.map(r => r.id));

const severity = z.enum(['low', 'medium', 'high', 'critical']);
/** No `critical`: a judge finding must never turn into a block. */
const judgeSeverity = z.enum(['low', 'medium', 'high']);
const CUSTOM_ID = /^custom-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CRITERION_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const customRule = z.strictObject({
  id: z.string().max(LIMITS.maxId).regex(CUSTOM_ID, 'id must look like custom-<slug>'),
  description: z.string().max(LIMITS.maxNote),
  pattern: z.string().min(1).max(LIMITS.maxPattern),
  requires: z.string().min(1).max(LIMITS.maxPattern).optional(),
  flags: z.string().max(4),
  severity,
  enabled: z.boolean(),
});

const criterion = z.strictObject({
  id: z.string().max(LIMITS.maxId).regex(CRITERION_ID, 'id must be a lowercase slug'),
  name: z.string().min(1).max(120),
  prompt: z.string().min(1, 'prompt is required').max(LIMITS.maxPrompt, `prompt is limited to ${LIMITS.maxPrompt} characters`),
  severity: judgeSeverity,
  enabled: z.boolean(),
});

const isLocalHost = (host: string): boolean => host === 'localhost' || host === '127.0.0.1' || host === '[::1]';

/** https anywhere, plain http only on loopback: the API key is sent to this URL. */
export function judgeUrlAllowed(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '' || /[?#]/.test(raw)) return false;
    return u.protocol === 'https:' || (u.protocol === 'http:' && isLocalHost(u.hostname));
  } catch {
    return false;
  }
}

const judge = z.strictObject({
  enabled: z.boolean(),
  baseUrl: z.string().max(300).refine(judgeUrlAllowed, 'baseUrl must be https (or http on localhost) without credentials').optional(),
  model: z.string().min(1).max(120).optional(),
  timeoutMs: z.number().int().min(1000).max(120_000).optional(),
  maxChars: z.number().int().min(1000).max(200_000).optional(),
  criteria: z.array(criterion).max(LIMITS.maxCriteria, `at most ${LIMITS.maxCriteria} criteria`),
});

const exemptionPath = z.string().max(200).refine(p => {
  const base = p.endsWith('/*') ? p.slice(0, -2) : p;
  return base.length > 0 && isSafeRelativePath(base) && !base.includes('*');
}, 'path must be a skill path or a `prefix/*` subtree');

const exemption = z.strictObject({
  path: exemptionPath,
  note: z.string().min(1, 'note is required').max(LIMITS.maxNote),
});

const policySchema = z.strictObject({
  version: z.literal(POLICY_VERSION),
  builtins: z.record(z.string(), z.strictObject({ enabled: z.boolean().optional(), severity: severity.optional() })),
  custom: z.array(customRule).max(LIMITS.maxCustomRules, `at most ${LIMITS.maxCustomRules} custom rules`),
  judge,
  exemptions: z.array(exemption).max(LIMITS.maxExemptions, `at most ${LIMITS.maxExemptions} exemptions`),
});

export type PolicyValidation = { readonly ok: true; readonly policy: ScanPolicy } | { readonly ok: false; readonly errors: readonly string[] };

function duplicates(values: readonly string[]): string[] {
  return values.filter((v, i) => values.indexOf(v) !== i);
}

/** Cross-field rules zod cannot express: uniqueness, built-in ids, and regex safety. */
function semanticErrors(policy: ScanPolicy): string[] {
  const errors: string[] = [];
  for (const id of Object.keys(policy.builtins)) {
    if (!BUILTIN_IDS.has(id)) errors.push(`builtins: unknown built-in rule "${id}"`);
  }
  for (const d of duplicates(policy.custom.map(r => r.id))) errors.push(`custom: duplicate id "${d}"`);
  for (const rule of policy.custom) {
    const bad = patternRejection(rule.pattern, rule.flags);
    if (bad) errors.push(`custom ${rule.id}: pattern ${bad}`);
    if (rule.requires !== undefined) {
      const badRequires = patternRejection(rule.requires, rule.flags);
      if (badRequires) errors.push(`custom ${rule.id}: requires pattern ${badRequires}`);
    }
  }
  for (const d of duplicates(policy.judge.criteria.map(c => c.id))) errors.push(`judge: duplicate criterion id "${d}"`);
  for (const d of duplicates(policy.exemptions.map(e => e.path))) errors.push(`exemptions: duplicate path "${d}"`);
  return errors;
}

export function validatePolicy(input: unknown): PolicyValidation {
  const parsed = policySchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map(i => `${i.path.join('.') || 'policy'}: ${i.message}`) };
  }
  const policy = parsed.data as ScanPolicy;
  const errors = semanticErrors(policy);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, policy };
}

/**
 * Read a stored value. Anything unusable (missing, corrupt, wrong version, no longer valid) yields the
 * empty policy, which means the built-in rules run unchanged: an outage never means "zero rules".
 */
export function parseStoredPolicy(stored: string | null | undefined): ScanPolicy {
  if (typeof stored !== 'string' || stored.length === 0) return EMPTY_POLICY;
  try {
    const result = validatePolicy(JSON.parse(stored));
    return result.ok ? result.policy : EMPTY_POLICY;
  } catch {
    return EMPTY_POLICY;
  }
}
