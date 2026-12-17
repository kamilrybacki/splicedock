// Built-in Phase 1 plan: one deterministic check over the tool manifest. It looks for
// text a human reviewer cannot see (zero-width / bidi / tag characters) and for
// instruction-like phrases aimed at the model. Both are review findings, not verdicts.

import type { CheckDescriptor, CheckResult, Plan, Signal } from '../../contracts/internal/mcp-guard/pipeline.js';
import type { JsonValue } from '../../contracts/internal/mcp-guard/subject.js';
import { compilePlan } from './plan.js';
import { enforcementOf } from './indicator-match.js';

import { HIDDEN_UNICODE, INSTRUCTION_PATTERNS } from './policy/catalog.js';

const MAX_DEPTH = 8;

export function collectManifestStrings(value: JsonValue, depth: number, out: string[]): void {
  if (typeof value === 'string') out.push(value);
  else if (depth >= MAX_DEPTH) return;
  else if (Array.isArray(value)) for (const v of value) collectManifestStrings(v, depth + 1, out);
  else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) { out.push(k); collectManifestStrings(v, depth + 1, out); }
  }
}

export interface HygieneOptions {
  readonly hidden?: 'off' | 'review' | 'weight';
  readonly instruction?: 'off' | 'review' | 'weight';
  readonly instructionPatterns?: readonly RegExp[];
}

export function manifestTools(manifest: JsonValue | undefined): readonly JsonValue[] | undefined {
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) return undefined;
  const tools = (manifest as { tools?: JsonValue }).tools;
  return Array.isArray(tools) ? tools : undefined;
}

export function manifestToolName(tool: JsonValue | undefined, index: number): string {
  const name = (tool as { name?: unknown } | null | undefined)?.name;
  return typeof name === 'string' ? name : `#${index}`;
}

const DEFAULT_PATTERNS = INSTRUCTION_PATTERNS.map(({ pattern }) => pattern);

export function manifestHygiene(facts: Readonly<Record<string, JsonValue>>, options: HygieneOptions = {}): CheckResult {
  const tools = manifestTools(facts['manifest']);
  if (!tools) return { coverage: 'failed', signals: [] };
  const patterns = options.instructionPatterns ?? DEFAULT_PATTERNS;
  const signals: Signal[] = [];
  tools.forEach((tool, i) => {
    const name = manifestToolName(tool, i);
    const texts: string[] = [];
    collectManifestStrings(tool, 0, texts);
    if (options.hidden !== 'off' && texts.some(t => HIDDEN_UNICODE.test(t))) {
      signals.push({ kind: 'hidden-unicode', category: 'hidden-text', group: `hidden:${name}`, evidenceIds: [`tool:${name}`], review: options.hidden !== 'weight' });
    }
    if (options.instruction !== 'off' && texts.some(t => patterns.some(pattern => pattern.test(t)))) {
      signals.push({ kind: 'instruction-text', category: 'injection', group: `injection:${name}`, evidenceIds: [`tool:${name}`], review: options.instruction !== 'weight' });
    }
  });
  return { coverage: 'complete', signals };
}

const CHECK: CheckDescriptor = { id: 'manifest-hygiene', version: 1, phase: 1, required: true, run: manifestHygiene };

function indicatorSnapshot(facts: Readonly<Record<string, JsonValue>>): CheckResult {
  const f = facts['indicatorSnapshot'];
  const current = f !== null && typeof f === 'object' && !Array.isArray(f) && (f as { readonly current?: JsonValue }).current === true;
  return { coverage: current ? 'complete' : 'failed', signals: [] };
}

const SNAPSHOT_CHECK: CheckDescriptor = { id: 'indicator-snapshot', version: 1, phase: 1, required: true, run: indicatorSnapshot };

function indicatorMatch(facts: Readonly<Record<string, JsonValue>>): CheckResult {
  const f = facts['indicatorMatches'];
  if (f === null || typeof f !== 'object' || Array.isArray(f) || (f as { complete?: JsonValue }).complete !== true) {
    return { coverage: 'failed', signals: [] };
  }
  const matches = (f as { matches?: JsonValue }).matches;
  if (!Array.isArray(matches)) return { coverage: 'failed', signals: [] };
  const signals: Signal[] = [];
  for (const m of matches) {
    const o = (m !== null && typeof m === 'object' && !Array.isArray(m) ? m : {}) as Record<string, JsonValue>;
    const id = `${String(o['source'])}:${String(o['kind'])}:${String(o['value'])}`;
    const base: Signal = { kind: 'known-bad-indicator', category: 'indicator', group: `indicator:${id}`, evidenceIds: [`indicator:${id}`] };
    const mode = o['mode'];
    // Built-in sources carry no mode and stay critical; custom sources derive the action from mode x label.
    if (mode === undefined) { signals.push({ ...base, critical: true }); continue; }
    const action = enforcementOf(String(mode), String(o['severity']));
    if (action === 'critical') signals.push({ ...base, critical: true });
    else if (action === 'review') signals.push({ ...base, review: true });
  }
  return { coverage: 'complete', signals };
}

const MATCH_CHECK: CheckDescriptor = { id: 'indicator-match', version: 1, phase: 1, required: true, run: indicatorMatch };

export interface DefaultPlanOptions {
  /** Hold the route until the required Dockwatch snapshots are current. Off unless Dockwatch is wired. */
  readonly requireIndicatorSnapshot?: boolean;
  /** Match indicators without requiring a current snapshot; for deployments with only optional sources. */
  readonly matchIndicators?: boolean;
}

export function buildDefaultPlan(options: DefaultPlanOptions = {}): Plan {
  const snap = options.requireIndicatorSnapshot === true;
  const match = snap || options.matchIndicators === true;
  return compilePlan(
    {
      weights: { 'hidden-text': 5, injection: 5 },
      categoryCaps: {},
      reviewThreshold: 5,
      requiredChecks: snap
        ? ['manifest-hygiene', 'indicator-snapshot', 'indicator-match']
        : match ? ['manifest-hygiene', 'indicator-match'] : ['manifest-hygiene'],
      judge: { enabled: false, required: false },
    },
    { checks: snap ? [CHECK, SNAPSHOT_CHECK, MATCH_CHECK] : match ? [CHECK, MATCH_CHECK] : [CHECK], gates: [] },
  );
}
