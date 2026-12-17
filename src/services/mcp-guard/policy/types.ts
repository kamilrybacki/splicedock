import type { JudgeCriterion } from '../../../common/judge-policy.js';

export const LIMITS = {
  maxCustomRules: 32, maxPattern: 500, maxId: 80, maxDescription: 400,
  maxCriteria: 16, maxPrompt: 1000, maxWeight: 100, maxScore: 1000, maxScoringEntries: 64,
  minJudgeChars: 1000, maxJudgeChars: 64_000, defaultJudgeChars: 16_000,
  maxJudgeTools: 64, minCacheTtlMs: 60_000, maxCacheTtlMs: 86_400_000, defaultCacheTtlMs: 3_600_000,
} as const;

export type Effect = 'review' | 'weight';
export type Scope = 'any' | 'name' | 'description' | 'schema';

export interface BuiltinOverride {
  readonly enabled?: boolean;
  readonly severity?: Effect;
  readonly weight?: number;
}

export interface CustomRule {
  readonly id: string;
  readonly description: string;
  readonly pattern: string;
  readonly flags: string;
  readonly scope: Scope;
  readonly category: string;
  readonly effect: Effect;
  readonly weight?: number;
  readonly enabled: boolean;
}

export interface ManifestJudgePolicy {
  readonly enabled: boolean;
  readonly required: boolean;
  readonly criteria: readonly JudgeCriterion[];
  readonly maxChars?: number;
  readonly cacheTtlMs?: number;
}

export interface McpGuardPolicy {
  readonly version?: 1;
  readonly builtins?: Readonly<Record<string, BuiltinOverride>>;
  readonly custom?: readonly CustomRule[];
  readonly scoring?: {
    readonly reviewThreshold?: number;
    readonly weights?: Readonly<Record<string, number>>;
    readonly categoryCaps?: Readonly<Record<string, number>>;
  };
  readonly judge?: ManifestJudgePolicy;
}
