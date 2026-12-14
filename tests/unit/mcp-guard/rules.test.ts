import { describe, expect, it } from 'vitest';
import { parseRule, RuleParseError } from '../../../src/services/mcp-guard/rules/parse.js';
import { validateRule } from '../../../src/services/mcp-guard/rules/validate.js';
import { evaluateRule } from '../../../src/services/mcp-guard/rules/evaluate.js';

const CHECK = `(f) => f.provenance === "absent" ? { kind: "unsigned", evidenceRef: f.provenanceRef } : null`;
const GATE = `(s) => s.counts.unsigned > 0 ? { action: "review", reason: "verify-origin" } : null`;

describe('parseRule', () => {
  it('accepts the ADR check and gate examples', () => {
    expect(parseRule(CHECK).param).toBe('f');
    expect(parseRule(GATE).param).toBe('s');
  });
  it.each([
    ['call', '(f) => f.x()'],
    ['import', '(f) => import("x")'],
    ['new', '(f) => new Foo()'],
    ['assignment', '(f) => (f.x = 1)'],
    ['update', '(f) => f.x++'],
    ['computed access', '(f) => f[f.k]'],
    ['block body', '(f) => { return 1; }'],
    ['function expr', '(f) => (function(){})'],
    ['template', '(f) => `a${f.x}`'],
    ['spread', '(f) => ({ ...f })'],
    ['array', '(f) => [1]'],
    ['two params', '(a, b) => a'],
    ['destructured param', '({a}) => a'],
    ['async', 'async (f) => 1'],
    ['regex', '(f) => /a/.test("a")'],
    ['not an arrow', 'f.x'],
    ['sequence', '(f) => (1, 2)'],
    ['typeof', '(f) => typeof f'],
    ['this', '(f) => this'],
    ['free identifier', '(f) => globalThis'],
    ['proto key', '(f) => f.__proto__'],
    ['constructor read', '(f) => f.constructor'],
    ['proto output key', '(f) => ({ __proto__: null })'],
    ['multiple statements', '(f) => 1; (f) => 2'],
    ['TS annotation', '(f: any) => 1'],
  ])('rejects %s', (_n, src) => {
    expect(() => parseRule(src)).toThrow(RuleParseError);
  });
  it('bounds source size and depth', () => {
    expect(() => parseRule(`(f) => "${'a'.repeat(5000)}"`)).toThrow(RuleParseError);
    expect(() => parseRule(`(f) => ${'!'.repeat(100)}f.a`)).toThrow(RuleParseError);
  });
});

describe('validateRule', () => {
  it('requires reads to be declared and output codes to be permitted', () => {
    const rule = parseRule(CHECK);
    const ok = { fields: ['provenance', 'provenanceRef'], outputs: { kind: ['unsigned'] } };
    expect(validateRule(rule, ok)).toEqual([]);
    expect(validateRule(rule, { ...ok, fields: ['provenance'] })).toEqual([expect.stringContaining('provenanceRef')]);
    expect(validateRule(rule, { ...ok, outputs: { kind: ['other'] } })[0]).toContain('unsigned');
  });
  it('allows nested declared paths', () => {
    expect(validateRule(parseRule(GATE), { fields: ['counts.unsigned'], outputs: { action: ['review'], reason: ['verify-origin'] } })).toEqual([]);
  });
});

describe('evaluateRule', () => {
  const limits = { maxSteps: 200, maxOutputBytes: 512 };
  it('evaluates match, non-match and missing evidence', () => {
    const rule = parseRule(CHECK);
    expect(evaluateRule(rule, { provenance: 'absent', provenanceRef: 'r1' }, limits)).toEqual({ ok: true, value: { kind: 'unsigned', evidenceRef: 'r1' } });
    expect(evaluateRule(rule, { provenance: 'verified', provenanceRef: 'r1' }, limits)).toEqual({ ok: true, value: null });
    expect(evaluateRule(rule, { provenance: 'absent' }, limits)).toEqual({ ok: false, code: 'missing-input' });
  });
  it('evaluates the gate', () => {
    expect(evaluateRule(parseRule(GATE), { counts: { unsigned: 2 } }, limits)).toEqual({ ok: true, value: { action: 'review', reason: 'verify-origin' } });
    expect(evaluateRule(parseRule(GATE), { counts: { unsigned: 0 } }, limits)).toEqual({ ok: true, value: null });
  });
  it('supports boolean/logical/comparison operators', () => {
    const r = (src: string, input: object) => evaluateRule(parseRule(src), input as never, limits);
    expect(r('(f) => !f.a && (f.n >= 2 || f.n < 0)', { a: false, n: 2 })).toEqual({ ok: true, value: true });
    expect(r('(f) => f.n !== 1', { n: 1 })).toEqual({ ok: true, value: false });
    expect(r('(f) => f.a ?? "d"', { a: null })).toEqual({ ok: true, value: 'd' });
  });
  it('does not read inherited properties', () => {
    expect(evaluateRule(parseRule('(f) => f.toString'), {}, limits)).toEqual({ ok: false, code: 'missing-input' });
  });
  it('fails on budget exhaustion and oversize output', () => {
    const deep = parseRule('(f) => f.a === 1 && f.a === 1 && f.a === 1 && f.a === 1');
    expect(evaluateRule(deep, { a: 1 }, { ...limits, maxSteps: 3 })).toEqual({ ok: false, code: 'budget' });
    expect(evaluateRule(parseRule(`(f) => ({ k: "${'x'.repeat(100)}" })`), {}, { ...limits, maxOutputBytes: 20 })).toEqual({ ok: false, code: 'output-too-large' });
  });
  it('cannot be influenced by or mutate the input', () => {
    const input = Object.freeze({ a: 1 });
    expect(evaluateRule(parseRule('(f) => f.a'), input, limits)).toEqual({ ok: true, value: 1 });
  });
});
