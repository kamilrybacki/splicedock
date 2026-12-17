import { matchRegexWindows } from '../../../common/regex-safety.js';
import type { CheckDescriptor, Plan, Signal } from '../../../contracts/internal/mcp-guard/pipeline.js';
import type { JsonValue } from '../../../contracts/internal/mcp-guard/subject.js';
import { canonicalize } from '../canonical.js';
import { buildDefaultPlan, collectManifestStrings, manifestHygiene, manifestTools, manifestToolName, type DefaultPlanOptions } from '../defaults.js';
import { sha256Hex } from '../digest.js';
import { compilePlan } from '../plan.js';
import { INSTRUCTION_PATTERNS } from './catalog.js';
import type { BuiltinOverride, McpGuardPolicy, Scope } from './types.js';

function signal(kind: string, category: string, group: string, tool: string, review: boolean): Signal {
  return { kind, category, group: `${group}:${tool}`, evidenceIds: [`tool:${tool}`], ...(review ? { review: true } : {}) };
}

function toolText(tool: JsonValue, scope: Scope): string[] {
  const record = tool !== null && typeof tool === 'object' && !Array.isArray(tool) ? tool as Record<string, JsonValue> : {};
  const value = scope === 'any' ? tool : scope === 'schema' ? [record['inputSchema'] ?? null, record['outputSchema'] ?? null] : record[scope] ?? null;
  const texts: string[] = [];
  collectManifestStrings(value, 0, texts);
  return texts;
}

function customCheck(policy: McpGuardPolicy): CheckDescriptor | undefined {
  const rules = (policy.custom ?? []).filter(rule => rule.enabled)
    .map(rule => ({ ...rule, re: new RegExp(rule.pattern, rule.flags) }));
  if (!rules.length) return undefined;
  return {
    id: 'operator-manifest-rules', version: 1, phase: 1, required: true,
    run(facts) {
      const tools = manifestTools(facts['manifest']);
      if (tools === undefined) return { coverage: 'failed', signals: [] };
      const signals: Signal[] = [];
      const texts = new Map([...new Set(rules.map(rule => rule.scope))]
        .map(scope => [scope, tools.map(tool => toolText(tool, scope))]));
      for (const rule of rules) {
        const matches = matchRegexWindows(rule.re, texts.get(rule.scope) ?? []);
        matches.forEach((match, index) => {
          if (match) signals.push(signal(rule.id, rule.category, rule.id, manifestToolName(tools[index], index), rule.effect === 'review'));
        });
      }
      return { coverage: 'complete', signals };
    },
  };
}

function hygiene(check: CheckDescriptor, policy: McpGuardPolicy): CheckDescriptor {
  const overrides = policy.builtins ?? {};
  if (!Object.keys(overrides).length) return check;
  const effect = (override?: BuiltinOverride) => override?.enabled === false ? 'off' : override?.severity;
  const patterns = INSTRUCTION_PATTERNS.filter(({ id }) => overrides[id]?.enabled !== false).map(({ pattern }) => pattern);
  return {
    ...check,
    run: facts => manifestHygiene(facts, {
      hidden: effect(overrides['hidden-unicode']),
      instruction: effect(overrides['instruction-text']),
      instructionPatterns: patterns,
    }),
  };
}

function effectiveWeights(policy: McpGuardPolicy, shipped: Plan): Readonly<Record<string, number>> {
  const weights = { ...shipped.policy.weights };
  for (const kind of ['hidden-unicode', 'instruction-text']) {
    const override = policy.builtins?.[kind];
    if (override?.weight !== undefined || override?.severity === 'weight') weights[kind] = override.weight ?? 5;
  }
  for (const rule of policy.custom ?? []) weights[rule.id] = rule.weight ?? (rule.effect === 'weight' ? 5 : 0);
  return { ...weights, ...policy.scoring?.weights };
}

export function buildPolicyPlan(policy: McpGuardPolicy, options: DefaultPlanOptions = {}): Plan {
  const shipped = buildDefaultPlan(options);
  if (Object.keys(policy).every(key => key === 'version')) return shipped;
  const custom = customCheck(policy);
  const checks = shipped.checks.map(check => check.id === 'manifest-hygiene' ? hygiene(check, policy) : check);
  if (custom) checks.push(custom);
  const plan = compilePlan({
    ...shipped.policy,
    weights: effectiveWeights(policy, shipped),
    categoryCaps: policy.scoring?.categoryCaps ?? shipped.policy.categoryCaps,
    reviewThreshold: policy.scoring?.reviewThreshold ?? shipped.policy.reviewThreshold,
    requiredChecks: custom ? [...shipped.policy.requiredChecks, custom.id] : shipped.policy.requiredChecks,
    judge: policy.judge ?? shipped.policy.judge,
  }, { checks, gates: shipped.gates });
  return { ...plan, revision: sha256Hex(canonicalize(JSON.parse(JSON.stringify(policy)))) };
}
