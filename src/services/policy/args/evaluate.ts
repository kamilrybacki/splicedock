import { minimatch } from 'minimatch';
import { ArgsCanonicalError, canonicalJson, UNEVALUABLE } from './canonical.js';
import { parsePath, resolvePath, type PathSegment } from './path.js';
import type { ArgsCondition, ArgsPolicyConfig } from './schema.js';

export type ArgsDecision =
  | { decision: 'allow' }
  | { decision: 'deny'; rule: string; why?: string }
  | { decision: 'approval'; rule: string; canonical: string };

interface CompiledCondition {
  segments: PathSegment[];
  spec: ArgsCondition;
  regex?: RegExp;
}
interface CompiledRule {
  label: string;
  tool?: string;
  conditions: CompiledCondition[];
  action: 'deny' | 'approval';
}
export interface CompiledArgsPolicy {
  rules: CompiledRule[];
}

const cache = new WeakMap<ArgsPolicyConfig, CompiledArgsPolicy>();

/** Compile once per config object. Throws if a regex or path is invalid. */
export function compileArgsPolicy(config: ArgsPolicyConfig): CompiledArgsPolicy {
  const hit = cache.get(config);
  if (hit) return hit;
  const rules = config.rules.map((rule, i): CompiledRule => {
    const whens = Array.isArray(rule.when) ? rule.when : [rule.when];
    return {
      label: rule.name ?? `#${i}`,
      tool: rule.tool,
      action: rule.action,
      conditions: whens.map(spec => ({
        spec,
        segments: parsePath(spec.path),
        regex: spec.regex === undefined ? undefined : new RegExp(spec.regex, spec.flags ?? ''),
      })),
    };
  });
  const compiled = { rules };
  cache.set(config, compiled);
  return compiled;
}

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : canonicalJson(value);
}

function isScalar(v: unknown): v is string | number | boolean {
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
}

function numericText(v: string): number | undefined {
  const t = v.trim();
  if (t === '') return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Scalars compare by string form, because http tools send every scalar as a string.
 * A number also equals a string that parses to the same finite number ("100.0", "1e2", " 0100").
 * Strings are compared code point exact. No Unicode normalization is done.
 */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!isScalar(a) || !isScalar(b)) return false;
  if (String(a) === String(b)) return true;
  if (typeof a === 'number' && typeof b === 'string') return numericText(b) === a;
  if (typeof b === 'number' && typeof a === 'string') return numericText(a) === b;
  return false;
}

function present(spec: ArgsCondition, value: unknown): boolean {
  if (spec.exists === false) return false;
  if (spec.equals !== undefined && !same(value, spec.equals)) return false;
  if (spec.in !== undefined && !spec.in.some(x => same(x, value))) return false;
  if (spec.not_in !== undefined && spec.not_in.some(x => same(x, value))) return false;
  return true;
}

/** Comparison operators fail closed: a present non-number counts as a match. */
function compare(spec: ArgsCondition, value: unknown): boolean {
  const checks: Array<[number | undefined, (v: number, b: number) => boolean]> = [
    [spec.gt, (v, b) => v > b],
    [spec.gte, (v, b) => v >= b],
    [spec.lt, (v, b) => v < b],
    [spec.lte, (v, b) => v <= b],
  ];
  return checks.every(([b, fn]) => b === undefined || !isNum(value) || fn(value, b));
}

function conditionMatches(c: CompiledCondition, root: unknown): boolean {
  const r = resolvePath(root, c.segments);
  const { spec } = c;
  if (!r.found) {
    if (spec.exists === false) return true;
    // Only not_in (and exists:false) can match a missing path. Any other operator beside it must also hold.
    const onlyNotIn = spec.not_in !== undefined;
    return onlyNotIn && spec.equals === undefined && spec.in === undefined && spec.regex === undefined &&
      spec.gt === undefined && spec.gte === undefined && spec.lt === undefined && spec.lte === undefined &&
      spec.exists === undefined;
  }
  if (spec.exists !== undefined && spec.exists !== true) return false;
  if (!present(spec, r.value) || !compare(spec, r.value)) return false;
  return c.regex === undefined || c.regex.test(textOf(r.value));
}

export function evaluateArgsPolicy(policy: CompiledArgsPolicy, tool: string, args: unknown): ArgsDecision {
  const applicable = policy.rules.filter(r => r.tool === undefined || minimatch(tool, r.tool));
  if (applicable.length === 0) return { decision: 'allow' };
  const root = args ?? {};
  let canonical: string;
  try {
    canonical = canonicalJson(root);
  } catch (err) {
    if (err instanceof ArgsCanonicalError) return { decision: 'deny', rule: 'unevaluable', why: UNEVALUABLE };
    throw err;
  }
  const hits = applicable.filter(r => r.conditions.every(c => conditionMatches(c, root)));
  const deny = hits.find(r => r.action === 'deny');
  if (deny) return { decision: 'deny', rule: deny.label };
  const approval = hits.find(r => r.action === 'approval');
  return approval ? { decision: 'approval', rule: approval.label, canonical } : { decision: 'allow' };
}
