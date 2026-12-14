import type { Coverage, Plan, Signal } from '../../contracts/internal/mcp-guard/pipeline.js';
import type { JsonValue } from '../../contracts/internal/mcp-guard/subject.js';

export interface CheckRun {
  readonly signals: readonly Signal[];
  readonly coverage: Readonly<Record<string, Coverage>>;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

/** Runs every planned check on its own frozen copy of the facts; a throwing check is `failed`. */
export function evaluateChecks(plan: Plan, facts: Readonly<Record<string, JsonValue>>): CheckRun {
  const signals: Signal[] = [];
  const coverage: Record<string, Coverage> = {};
  for (const check of plan.checks) {
    try {
      const result = check.run(deepFreeze(structuredClone(facts)));
      coverage[check.id] = result.coverage;
      if (result.coverage === 'complete') signals.push(...result.signals);
    } catch {
      coverage[check.id] = 'failed';
    }
  }
  return { signals, coverage };
}
