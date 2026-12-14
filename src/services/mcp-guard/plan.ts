import type { CheckDescriptor, GateDescriptor, Plan, Policy, Registry } from '../../contracts/internal/mcp-guard/pipeline.js';

export class PlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlanError';
  }
}

const byPhaseThenId = <T extends { phase: number; id: string }>(a: T, b: T): number =>
  a.phase - b.phase || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function assertUnique(kind: string, items: readonly { id: string; version: number; phase: number }[]): void {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) throw new PlanError(`duplicate ${kind} id: ${item.id}`);
    seen.add(item.id);
    if (!Number.isInteger(item.version) || item.version < 1) {
      throw new PlanError(`${kind} ${item.id}: version must be a positive integer`);
    }
    if (!Number.isInteger(item.phase)) throw new PlanError(`${kind} ${item.id}: phase must be an integer`);
  }
}

/** Validates the registry against the policy and returns a canonically ordered plan. */
export function compilePlan(policy: Policy, registry: Registry): Plan {
  assertUnique('check', registry.checks);
  assertUnique('gate', registry.gates);
  const ids = new Set(registry.checks.map(c => c.id));
  for (const required of policy.requiredChecks) {
    if (!ids.has(required)) throw new PlanError(`required check is not registered: ${required}`);
  }
  const checks: readonly CheckDescriptor[] = [...registry.checks].sort(byPhaseThenId);
  const gates: readonly GateDescriptor[] = [...registry.gates].sort(byPhaseThenId);
  return { checks, gates, policy };
}
