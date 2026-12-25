// Result shapes of the processor sandbox, kept in the core so the dry run (core) can use
// them without importing the QuickJS adapter.

import type { Label } from './source-rules.js';

/**
 * The WebAssembly module failed, not only the script in it. No later answer of that sandbox can
 * be trusted, so the whole run has to stop. An ordinary throw or timeout only skips its row.
 */
export class SandboxBrokenError extends Error {
  constructor() {
    super('the script broke its sandbox, usually by recursing too deeply');
  }
}

export interface ProcessedIndicator {
  readonly kind: 'host' | 'package';
  readonly value: string;
  readonly label: Label;
}

/** Fixed reason codes for why `process(row)` output was (partly) discarded. */
export type ProcessedDropReason =
  | 'result_too_large'
  | 'not_json'
  | 'not_object'
  | 'bad_kind'
  | 'value_not_string'
  | 'cap_256';

export interface ProcessedExplanation {
  readonly indicators: readonly ProcessedIndicator[];
  readonly drops: readonly ProcessedDropReason[];
  /** How many kept indicators had a missing or invalid label coerced to `unknown`. */
  readonly coerced: number;
}

export type ProcessOutcome = 'ok' | 'threw' | 'timeout' | 'limit';

export interface ProcessInspection extends ProcessedExplanation {
  readonly outcome: ProcessOutcome;
}
