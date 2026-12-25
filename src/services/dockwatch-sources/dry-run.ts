// Admin dry run of a processor/classifier over a pasted sample (Dockwatch → Sources wizard).
// It runs the SAME pipeline as a live source — esbuild type-strip, QuickJS sandbox, parse,
// map, normalise — but over a small, user-supplied sample and with no network access. The
// source and the sample are untrusted: nothing here logs them, and every error and drop
// reason is fixed text, so neither is ever echoed back except as the indicator values the
// user's own code produced from the user's own sample.

import { z } from 'zod';
import { mappingSchema, parserSchema, type Label } from './definition.js';
import { mapRow, normalizeHost, normalizePackage, type MappedRecord } from './map.js';
import { parseRows } from './parse.js';
import { MAX_SOURCE_CHARS } from './source-rules.js';
import { SandboxBrokenError, type ProcessInspection, type ProcessedDropReason, type ProcessOutcome } from './processor-results.js';

export const DRY_RUN_MAX_SAMPLE_CHARS = 48 * 1024;
export const DRY_RUN_MAX_ROWS = 50;
const MAX_VALUE_CHARS = 300;

export const dryRunInputSchema = z.strictObject({
  mode: z.enum(['process', 'classify', 'map']),
  source: z.string().max(MAX_SOURCE_CHARS),
  parser: parserSchema,
  sample: z.string().max(DRY_RUN_MAX_SAMPLE_CHARS),
  mapping: mappingSchema.optional(),
  defaultLabel: z.enum(['informational', 'suspicious', 'malicious']).default('suspicious'),
});

export type DryRunInput = z.input<typeof dryRunInputSchema>;

export type DryRunDropReason = ProcessedDropReason | 'host_invalid' | 'package_invalid' | 'mapping_empty';

export interface DryRunEmitted {
  readonly kind: 'host' | 'package';
  readonly value: string;
  readonly label: Label;
}

export interface DryRunRow {
  readonly index: number;
  readonly outcome: ProcessOutcome;
  readonly emitted: readonly DryRunEmitted[];
  readonly drops: readonly DryRunDropReason[];
  /** Kept indicators whose label was missing or invalid and became `unknown`. */
  readonly coerced: number;
}

export interface DryRunTotals {
  readonly rows: number;
  readonly emitted: number;
  readonly dropped: number;
  readonly failed: number;
}

export type DryRunResult =
  | { readonly ok: true; readonly rows: readonly DryRunRow[]; readonly totals: DryRunTotals; readonly truncated: boolean }
  | { readonly ok: false; readonly error: string };

export interface DryRunDeps {
  readonly compile: (tsSource: string) => Promise<
    | { readonly ok: true; readonly sandbox: { classify(record: unknown): Label; dispose(): void } }
    | { readonly ok: false; readonly error: string }
  >;
  readonly compileProcessor?: (tsSource: string) => Promise<
    | { readonly ok: true; readonly sandbox: { inspect(row: unknown): ProcessInspection; dispose(): void } }
    | { readonly ok: false; readonly error: string }
  >;
}

/** Fixed texts; compile errors from transpile.ts are fixed text too and pass through. */
const ERR_INPUT = 'invalid dry-run request';
const ERR_SAMPLE = 'sample could not be parsed';
const ERR_UNAVAILABLE = 'processor dry run unavailable';
const ERR_FAILED = 'dry run failed';

function clip(value: string): string {
  return value.length > MAX_VALUE_CHARS ? `${value.slice(0, MAX_VALUE_CHARS)}…` : value;
}

function processRow(index: number, inspection: ProcessInspection): DryRunRow {
  const emitted: DryRunEmitted[] = [];
  const drops: DryRunDropReason[] = [...inspection.drops];
  for (const c of inspection.indicators) {
    const value = c.kind === 'host' ? normalizeHost(c.value) : normalizePackage(c.value);
    if (value === null) {
      drops.push(c.kind === 'host' ? 'host_invalid' : 'package_invalid');
      continue;
    }
    emitted.push({ kind: c.kind, value: clip(value), label: c.label });
  }
  return { index, outcome: inspection.outcome, emitted, drops, coerced: inspection.coerced };
}

function totalsOf(rows: readonly DryRunRow[]): DryRunTotals {
  let emitted = 0;
  let dropped = 0;
  let failed = 0;
  for (const row of rows) {
    emitted += row.emitted.length;
    dropped += row.drops.length;
    if (row.outcome !== 'ok') failed += 1;
  }
  return { rows: rows.length, emitted, dropped, failed };
}

async function runProcess(deps: DryRunDeps, source: string, rows: readonly unknown[]): Promise<DryRunResult | DryRunRow[]> {
  if (deps.compileProcessor === undefined) return { ok: false, error: ERR_UNAVAILABLE };
  const compiled = await deps.compileProcessor(source);
  if (!compiled.ok) return { ok: false, error: compiled.error };
  try {
    return rows.map((row, index) => processRow(index, compiled.sandbox.inspect(row)));
  } finally {
    compiled.sandbox.dispose();
  }
}

function mapRows(
  rows: readonly unknown[],
  mapping: z.infer<typeof mappingSchema>,
  label: (record: MappedRecord) => Label,
): DryRunRow[] {
  return rows.map((row, index): DryRunRow => {
    const record: MappedRecord | null = mapRow(mapping, row);
    if (record === null) return { index, outcome: 'ok', emitted: [], drops: ['mapping_empty'], coerced: 0 };
    return { index, outcome: 'ok', emitted: [{ kind: record.kind, value: clip(record.value), label: label(record) }], drops: [], coerced: 0 };
  });
}

async function runClassify(
  deps: DryRunDeps,
  source: string,
  rows: readonly unknown[],
  mapping: z.infer<typeof mappingSchema>,
): Promise<DryRunResult | DryRunRow[]> {
  const compiled = await deps.compile(source);
  if (!compiled.ok) return { ok: false, error: compiled.error };
  try {
    return mapRows(rows, mapping, record => compiled.sandbox.classify(record));
  } finally {
    compiled.sandbox.dispose();
  }
}

export async function runDryRun(input: unknown, deps: DryRunDeps): Promise<DryRunResult> {
  const parsedInput = dryRunInputSchema.safeParse(input);
  if (!parsedInput.success) return { ok: false, error: ERR_INPUT };
  const { mode, source, parser, sample, mapping, defaultLabel } = parsedInput.data;
  if (mode !== 'process' && mapping === undefined) return { ok: false, error: ERR_INPUT };
  let allRows: readonly unknown[];
  try {
    allRows = parseRows(parser, sample).rows;
  } catch {
    return { ok: false, error: ERR_SAMPLE };
  }
  const rows = allRows.slice(0, DRY_RUN_MAX_ROWS);
  try {
    const result = mode === 'process'
      ? await runProcess(deps, source, rows)
      : mode === 'classify'
        ? await runClassify(deps, source, rows, mapping!)
        : mapRows(rows, mapping!, () => defaultLabel);
    if (!Array.isArray(result)) return result as DryRunResult;
    return { ok: true, rows: result, totals: totalsOf(result), truncated: allRows.length > rows.length };
  } catch (error) {
    return { ok: false, error: error instanceof SandboxBrokenError ? error.message : ERR_FAILED };
  }
}
