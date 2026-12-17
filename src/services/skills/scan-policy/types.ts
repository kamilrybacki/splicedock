// Operator-defined skill-scan policy, edited in the Dockwatch panel. One JSON document, versioned,
// stored as a runtime setting. The built-in rules stay in code; the policy only overrides them.

import type { Severity } from '../scan/index.js';

export const POLICY_VERSION = 1;

/** Judge criteria can only escalate to human review, so they may never carry `critical` (it would block). */
export type JudgeSeverity = 'low' | 'medium' | 'high';

export interface BuiltinOverride {
  readonly enabled?: boolean;
  readonly severity?: Severity;
}

export interface CustomRegexRule {
  readonly id: string;
  readonly description: string;
  readonly pattern: string;
  readonly requires?: string;
  readonly flags: string;
  readonly severity: Severity;
  readonly enabled: boolean;
}

export interface JudgeCriterion {
  readonly id: string;
  readonly name: string;
  readonly prompt: string;
  readonly severity: JudgeSeverity;
  readonly enabled: boolean;
}

export interface JudgeSettings {
  readonly enabled: boolean;
  /** Absent = fall back to the SPLICEDOCK_SKILLS_JUDGE_* environment. */
  readonly baseUrl?: string;
  readonly model?: string;
  readonly timeoutMs?: number;
  readonly maxChars?: number;
  readonly criteria: readonly JudgeCriterion[];
}

/** A skill (or a `prefix/*` subtree) that is not scanned. Operator-origin skills only. */
export interface ScanExemption {
  readonly path: string;
  readonly note: string;
}

export interface ScanPolicy {
  readonly version: typeof POLICY_VERSION;
  readonly builtins: Readonly<Record<string, BuiltinOverride>>;
  readonly custom: readonly CustomRegexRule[];
  readonly judge: JudgeSettings;
  readonly exemptions: readonly ScanExemption[];
}

export const EMPTY_POLICY: ScanPolicy = Object.freeze({
  version: POLICY_VERSION,
  builtins: Object.freeze({}),
  custom: Object.freeze([]),
  judge: Object.freeze({ enabled: false, criteria: Object.freeze([]) }),
  exemptions: Object.freeze([]),
});

export const LIMITS = Object.freeze({
  maxCustomRules: 50,
  maxCriteria: 20,
  maxExemptions: 100,
  maxPattern: 500,
  maxPrompt: 2000,
  maxNote: 300,
  maxId: 80,
});
