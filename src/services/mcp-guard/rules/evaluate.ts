import type { ParsedRule, RuleExpr, RuleLimits, RuleResult } from '../../../contracts/internal/mcp-guard/rules.js';

class Abort extends Error {
  constructor(readonly code: 'missing-input' | 'budget' | 'type-error') {
    super(code);
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

function compare(op: '<' | '<=' | '>' | '>=', l: unknown, r: unknown): boolean {
  const ok = (typeof l === 'number' && typeof r === 'number') || (typeof l === 'string' && typeof r === 'string');
  if (!ok) throw new Abort('type-error');
  const a = l as number | string;
  const b = r as number | string;
  return op === '<' ? a < b : op === '<=' ? a <= b : op === '>' ? a > b : a >= b;
}

/** Bounded interpreter: no host access, own properties only, step and output budgets. */
export function evaluateRule(rule: ParsedRule, input: unknown, limits: RuleLimits): RuleResult {
  let steps = 0;
  const ev = (e: RuleExpr): unknown => {
    if (++steps > limits.maxSteps) throw new Abort('budget');
    switch (e.t) {
      case 'lit': return e.v;
      case 'param': return input;
      case 'get': {
        const o = ev(e.obj);
        if (!isRecord(o) || !Object.hasOwn(o, e.key)) throw new Abort('missing-input');
        return o[e.key];
      }
      case 'bin': {
        const l = ev(e.l);
        const r = ev(e.r);
        return e.op === '===' ? l === r : e.op === '!==' ? l !== r : compare(e.op, l, r);
      }
      case 'log': {
        const l = ev(e.l);
        if (e.op === '&&') return l ? ev(e.r) : l;
        if (e.op === '||') return l ? l : ev(e.r);
        return l ?? ev(e.r);
      }
      case 'not': return !ev(e.x);
      case 'neg': {
        const v = ev(e.x);
        if (typeof v !== 'number') throw new Abort('type-error');
        return -v;
      }
      case 'cond': return ev(e.c) ? ev(e.a) : ev(e.b);
      case 'obj': return Object.fromEntries(e.props.map(([k, v]) => [k, ev(v)]));
    }
  };
  try {
    const value = ev(rule.body);
    const size = new TextEncoder().encode(JSON.stringify(value) ?? '').length;
    return size > limits.maxOutputBytes ? { ok: false, code: 'output-too-large' } : { ok: true, value };
  } catch (e) {
    if (e instanceof Abort) return { ok: false, code: e.code };
    throw e;
  }
}
