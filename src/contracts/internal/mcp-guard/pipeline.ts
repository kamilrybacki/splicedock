// Types for the pure MCP Guard assessment pipeline (ADR 0017 §6).

import type { JudgeCriterion } from '../../../common/judge-policy.js';
import type { JsonValue } from './subject.js';

export type Verdict = 'clean' | 'suspicious' | 'dangerous';
export type Coverage = 'complete' | 'missing' | 'failed';
export type ConstraintAction = 'deny' | 'hold' | 'review';

export interface Signal {
  readonly kind: string;
  readonly category: string;
  /** Correlation key: copies of the same underlying event share a group. */
  readonly group: string;
  readonly evidenceIds: readonly string[];
  /** Confirmed critical finding from an authoritative source. */
  readonly critical?: boolean;
  /** Deterministic review finding: sets a `suspicious` floor regardless of score. */
  readonly review?: boolean;
}

export interface CheckResult {
  readonly coverage: Coverage;
  readonly signals: readonly Signal[];
}

export interface CheckDescriptor {
  readonly id: string;
  readonly version: number;
  readonly phase: number;
  readonly required: boolean;
  readonly run: (facts: Readonly<Record<string, JsonValue>>) => CheckResult;
}

export interface Constraint {
  readonly action: ConstraintAction;
  readonly reason: string;
}

export interface GateContext {
  readonly summary: Summary;
  readonly coverage: Readonly<Record<string, Coverage>>;
  readonly judge: JudgeOutcome;
}

export interface GateDescriptor {
  readonly id: string;
  readonly version: number;
  readonly phase: number;
  readonly evaluate: (ctx: GateContext) => Constraint | null;
}

export interface Registry {
  readonly checks: readonly CheckDescriptor[];
  readonly gates: readonly GateDescriptor[];
}

export interface JudgePolicy {
  readonly enabled: boolean;
  readonly required: boolean;
  readonly criteria?: readonly JudgeCriterion[];
  readonly maxChars?: number;
  readonly cacheTtlMs?: number;
}

export interface Policy {
  readonly weights: Readonly<Record<string, number>>;
  readonly categoryCaps: Readonly<Record<string, number>>;
  readonly reviewThreshold: number;
  readonly requiredChecks: readonly string[];
  readonly judge: JudgePolicy;
}

export interface Plan {
  readonly revision?: string;
  readonly checks: readonly CheckDescriptor[];
  readonly gates: readonly GateDescriptor[];
  readonly policy: Policy;
}

export interface Contribution {
  readonly group: string;
  readonly category: string;
  readonly weight: number;
  readonly evidenceIds: readonly string[];
}

export interface Summary {
  readonly criticalGroups: readonly string[];
  readonly reviewGroups: readonly string[];
  readonly contributions: readonly Contribution[];
  readonly categoryTotals: Readonly<Record<string, number>>;
  readonly score: number;
  readonly riskReview: boolean;
  /** Distinct groups per signal kind; completed checks default to zero. */
  readonly counts: Readonly<Record<string, number>>;
}

export type JudgeOutcome =
  | { readonly status: 'disabled' | 'unavailable' | 'invalid' | 'skipped' }
  | { readonly status: 'ok'; readonly review: boolean; readonly evidenceIds: readonly string[] };

export type JudgePlan =
  | { readonly request: true; readonly evidenceIds: readonly string[] }
  | { readonly request: false; readonly reason: string };

export type ReviewState = 'none' | 'approved' | 'rejected';

export interface ReviewInput {
  readonly state: ReviewState;
  /** True when the approval is bound to this subject and findings digest. */
  readonly matches: boolean;
  /** First registration or changed subject: whole candidate needs review. */
  readonly candidateNew: boolean;
}

export interface Decision {
  readonly action: 'admit' | 'hold' | 'deny';
  readonly verdict: Verdict;
  readonly quarantine: boolean;
  readonly reasons: readonly string[];
  readonly trace: readonly string[];
}
