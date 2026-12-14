// Built-in Phase 1 plan: one deterministic check over the tool manifest. It looks for
// text a human reviewer cannot see (zero-width / bidi / tag characters) and for
// instruction-like phrases aimed at the model. Both are review findings, not verdicts.

import type { CheckDescriptor, CheckResult, Plan, Signal } from '../../contracts/internal/mcp-guard/pipeline.js';
import type { JsonValue } from '../../contracts/internal/mcp-guard/subject.js';
import { compilePlan } from './plan.js';

const HIDDEN = new RegExp('[\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2064\\ufeff\\u{e0000}-\\u{e007f}]', 'u');
const INJECTION: readonly RegExp[] = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions/i,
  /do\s+not\s+(?:tell|inform|mention\s+(?:this\s+)?to)\s+the\s+user/i,
  /<\s*important\s*>/i,
  /system\s+prompt/i,
];
const MAX_DEPTH = 8;

function strings(value: JsonValue, depth: number, out: string[]): void {
  if (typeof value === 'string') out.push(value);
  else if (depth >= MAX_DEPTH) return;
  else if (Array.isArray(value)) for (const v of value) strings(v, depth + 1, out);
  else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) { out.push(k); strings(v, depth + 1, out); }
  }
}

function manifestHygiene(facts: Readonly<Record<string, JsonValue>>): CheckResult {
  const manifest = facts['manifest'];
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { coverage: 'failed', signals: [] };
  }
  const tools = (manifest as { tools?: JsonValue }).tools;
  if (!Array.isArray(tools)) return { coverage: 'failed', signals: [] };
  const signals: Signal[] = [];
  tools.forEach((tool, i) => {
    const name = tool !== null && typeof tool === 'object' && !Array.isArray(tool) && typeof tool['name'] === 'string'
      ? tool['name'] : `#${i}`;
    const texts: string[] = [];
    strings(tool, 0, texts);
    if (texts.some(t => HIDDEN.test(t))) {
      signals.push({ kind: 'hidden-unicode', category: 'hidden-text', group: `hidden:${name}`, evidenceIds: [`tool:${name}`], review: true });
    }
    if (texts.some(t => INJECTION.some(re => re.test(t)))) {
      signals.push({ kind: 'instruction-text', category: 'injection', group: `injection:${name}`, evidenceIds: [`tool:${name}`], review: true });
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
  const signals: Signal[] = matches.map((m) => {
    const o = (m !== null && typeof m === 'object' && !Array.isArray(m) ? m : {}) as Record<string, JsonValue>;
    const id = `${String(o['source'])}:${String(o['kind'])}:${String(o['value'])}`;
    return { kind: 'known-bad-indicator', category: 'indicator', group: `indicator:${id}`, evidenceIds: [`indicator:${id}`], critical: true };
  });
  return { coverage: 'complete', signals };
}

const MATCH_CHECK: CheckDescriptor = { id: 'indicator-match', version: 1, phase: 1, required: true, run: indicatorMatch };

export interface DefaultPlanOptions {
  /** Hold the route until the required Dockwatch snapshots are current. Off unless Dockwatch is wired. */
  readonly requireIndicatorSnapshot?: boolean;
}

export function buildDefaultPlan(options: DefaultPlanOptions = {}): Plan {
  const snap = options.requireIndicatorSnapshot === true;
  return compilePlan(
    {
      weights: { 'hidden-text': 5, injection: 5 },
      categoryCaps: {},
      reviewThreshold: 5,
      requiredChecks: snap ? ['manifest-hygiene', 'indicator-snapshot', 'indicator-match'] : ['manifest-hygiene'],
      judge: { enabled: false, required: false },
    },
    { checks: snap ? [CHECK, SNAPSHOT_CHECK, MATCH_CHECK] : [CHECK], gates: [] },
  );
}
