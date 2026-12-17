import { DEFAULT_RULES, type ScanRule } from '../scan/index.js';
import type { SkillOrigin } from '../types.js';
import type { JudgeCriterion, ScanPolicy } from './types.js';

const CUSTOM_WINDOW_CHARS = 2048;

/** Built-ins with the operator's enable/severity overrides applied (every entry sharing an id), then custom rules. */
export function effectiveRules(policy: ScanPolicy): readonly ScanRule[] {
  const builtin = DEFAULT_RULES.flatMap((rule): ScanRule[] => {
    const override = policy.builtins[rule.id];
    if (override === undefined) return [rule];
    if (override.enabled === false) return [];
    return [override.severity === undefined ? rule : { ...rule, severity: override.severity }];
  });
  const custom = policy.custom.filter(r => r.enabled).map((r): ScanRule => ({
    id: r.id,
    severity: r.severity,
    pattern: new RegExp(r.pattern, r.flags),
    windowChars: CUSTOM_WINDOW_CHARS,
    ...(r.requires === undefined ? {} : { requires: new RegExp(r.requires, r.flags) }),
  }));
  return [...builtin, ...custom];
}

/** Enabled judge criteria; none when the judge itself is switched off. */
export function activeCriteria(policy: ScanPolicy): readonly JudgeCriterion[] {
  return policy.judge.enabled ? policy.judge.criteria.filter(c => c.enabled) : [];
}

/**
 * Whether the skill is excluded from scanning. Agent-authored skills (import/learn) are never exempt:
 * ADR 0015 requires an approved review for them whatever the operator lists here.
 */
export function isExempt(policy: ScanPolicy, skillPath: string, origin: SkillOrigin): boolean {
  if (origin !== 'operator') return false;
  return policy.exemptions.some(({ path }) => (path.endsWith('/*')
    ? skillPath.startsWith(path.slice(0, -1))
    : skillPath === path));
}
