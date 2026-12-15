import type { JudgeOutcome, JudgePolicy, Plan, Signal } from '../../contracts/internal/mcp-guard/pipeline.js';
import type { JsonValue, ManifestProjection } from '../../contracts/internal/mcp-guard/subject.js';
import { buildDefaultPlan } from './defaults.js';
import { canonicalize } from './canonical.js';
import { evaluateChecks } from './checks.js';
import { sha256Hex } from './digest.js';
import { evaluateGates } from './gates.js';
import { planJudge } from './judge-plan.js';
import { summarize } from './summarize.js';

export interface ManifestJudgeFlag {
  readonly tool: string;
  readonly criterion: string;
  readonly reason: string;
}

export type ManifestJudge = (input: {
  readonly manifest: ManifestProjection;
  readonly subjectDigest: string;
  readonly policy: JudgePolicy;
}) => Promise<readonly ManifestJudgeFlag[] | undefined>;

export async function resolveAdmissionPlan(source: Plan | (() => Promise<Plan>), fallback?: Plan): Promise<Plan> {
  try {
    return typeof source === 'function' ? await source() : source;
  } catch {
    return fallback ?? buildDefaultPlan({ requireIndicatorSnapshot: true });
  }
}

async function judgeManifest(
  judge: ManifestJudge | undefined,
  input: Parameters<ManifestJudge>[0],
): Promise<readonly ManifestJudgeFlag[] | undefined> {
  try { return await judge?.(input); } catch { return undefined; }
}

function judgeSignals(flags: readonly ManifestJudgeFlag[]): readonly Signal[] {
  return flags.map(({ tool, criterion }) => ({
    kind: `judge:${criterion}`, category: 'judge', group: `judge:${criterion}:${tool}`,
    evidenceIds: [`tool:${tool}`], review: true,
  }));
}

export async function assessManifest(input: {
  readonly plan: Plan;
  readonly manifest: ManifestProjection;
  readonly subjectDigest: string;
  readonly facts: Readonly<Record<string, JsonValue>>;
  readonly judge?: ManifestJudge;
}) {
  const { plan } = input;
  const run = evaluateChecks(plan, input.facts);
  const initial = summarize(run.signals, plan.policy);
  const request = planJudge(initial, plan.policy);
  const flags = request.request ? await judgeManifest(input.judge, { ...input, policy: plan.policy.judge }) : undefined;
  const evidenceIds = flags?.map(({ tool }) => `tool:${tool}`) ?? [];
  const judge: JudgeOutcome = flags !== undefined ? { status: 'ok', review: flags.length > 0, evidenceIds }
    : { status: request.request ? 'unavailable' : plan.policy.judge.enabled ? 'skipped' : 'disabled' };
  const signals = flags?.length ? [...run.signals, ...judgeSignals(flags)] : run.signals;
  const summary = flags?.length ? summarize(signals, plan.policy) : initial;
  const constraints = evaluateGates(plan, { summary, coverage: run.coverage, judge });
  const findings = { signals, coverage: run.coverage };
  const findingsDigest = sha256Hex(canonicalize(findings));
  const policyRevision = plan.revision ?? sha256Hex(canonicalize(plan.policy));
  return { summary, constraints, findings, findingsDigest, policyRevision, judgeStatus: judge.status, flags };
}
