// Optional model-based review of skill content. The model can only escalate:
// it adds a medium finding and never clears or creates a `dangerous` verdict.

import { decodeText, excerpt } from './scan/text.js';
import type { Finding, Verdict } from './scan/index.js';

/** An operator-defined judge criterion. Severity is the operator's, never the model's. */
export interface SemanticCriterion {
  readonly id: string;
  readonly name: string;
  readonly prompt: string;
  readonly severity: 'low' | 'medium' | 'high';
}

/** One criterion the judge says the skill violates. */
export interface SemanticFlag {
  readonly id: string;
  readonly severity: 'low' | 'medium' | 'high';
  readonly reason: string;
}

/** What the judge adapter reports. Outage and size are typed variants, so
 *  model-written reason text can never be mistaken for them. */
export type SemanticResult =
  | { readonly kind: 'allow' }
  | { readonly kind: 'escalate'; readonly reason: string }
  | { readonly kind: 'flagged'; readonly flags: readonly SemanticFlag[] }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'too_large' };

/** Async port: judge the files of one skill. Built at the composition root. */
export type SemanticReview = (
  files: readonly { path: string; bytes: Uint8Array }[],
  criteria?: readonly SemanticCriterion[],
) => Promise<SemanticResult>;

/** Default semantic calls one catalog refresh may make. */
export const DEFAULT_SEMANTIC_BUDGET_PER_REFRESH = 20;

export type SemanticOutcome =
  | { readonly kind: 'clear' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'finding'; readonly finding: Finding }
  | { readonly kind: 'findings'; readonly findings: readonly Finding[] };

const finding = (ruleId: string, text: string): Finding =>
  ({ ruleId, severity: 'medium', file: '', line: 0, excerpt: excerpt(text) });

/** Run the port and translate its answer. A throw counts as unavailable. */
export async function runSemanticReview(
  review: SemanticReview,
  files: readonly { path: string; bytes: Uint8Array }[],
  criteria?: readonly SemanticCriterion[],
): Promise<SemanticOutcome> {
  let result: SemanticResult;
  try {
    result = await review(files, criteria);
  } catch {
    return { kind: 'unavailable' };
  }
  switch (result.kind) {
    case 'allow': return { kind: 'clear' };
    case 'unavailable': return { kind: 'unavailable' };
    case 'too_large':
      return { kind: 'finding', finding: finding('semantic-skipped-too-large', 'skill too large for semantic review') };
    case 'escalate': return { kind: 'finding', finding: finding('semantic-review', result.reason) };
    case 'flagged':
      if (result.flags.length === 0) return { kind: 'clear' };
      return {
        kind: 'findings',
        findings: result.flags.map(flag => ({
          ...finding(`semantic-${flag.id}`, `[${flag.id}] ${flag.reason}`),
          severity: flag.severity,
        })),
      };
    default: return { kind: 'unavailable' };
  }
}

/** Marker for `semantic-unavailable`, kept for logging by callers. */
export const SEMANTIC_UNAVAILABLE_FINDING: Finding = finding('semantic-unavailable', 'semantic review unavailable');
/** The same for a skill that the first scan of a start leaves to the next one. */
export const SEMANTIC_NOT_ASKED_FINDING: Finding = finding('semantic-not-asked-yet', 'the model is asked right after the start');

/**
 * Concatenate text files under path headers. Binary files are skipped.
 * Returns undefined when the total exceeds `maxChars`, so nothing is sent.
 */
export function buildSemanticPayload(
  files: readonly { path: string; bytes: Uint8Array }[],
  maxChars: number,
): string | undefined {
  let total = 0;
  const parts: string[] = [];
  for (const file of files) {
    const text = decodeText(file.bytes);
    if (text === undefined) continue;
    const part = `=== ${file.path} ===\n${text}`;
    total += part.length + (parts.length > 0 ? 1 : 0);
    if (total > maxChars) return undefined;
    parts.push(part);
  }
  return parts.join('\n');
}

const RANK: Record<Verdict, number> = { clean: 0, suspicious: 1, dangerous: 2 };

/** True when `next` is strictly more severe than `previous`. */
export function isWorse(next: string, previous: string): boolean {
  const rank = (value: string): number => (value in RANK ? RANK[value as Verdict] : RANK.suspicious);
  return rank(next) > rank(previous);
}

/** Stored model findings survive a deterministic rescan. */
export const keepSemantic = (findings: readonly Finding[]): Finding[] =>
  findings.filter((item) => item.ruleId.startsWith('semantic-'));
