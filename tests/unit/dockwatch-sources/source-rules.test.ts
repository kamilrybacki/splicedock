import { describe, expect, it } from 'vitest';
import { checkSourceRules, MAX_SOURCE_CHARS } from '../../../src/services/dockwatch-sources/source-rules.js';

describe('checkSourceRules', () => {
  it('accepts a plain processor and a classifier', () => {
    expect(checkSourceRules('export function process(row) { return null; }', 'process')).toEqual([]);
    expect(checkSourceRules('function classify(r) { return "ignore"; }', 'classify')).toEqual([]);
  });

  it('reports every forbidden construct with its range', () => {
    const src = "function process(row) {}\n// import x\nconst a = require('x');\nexport { a } from 'y';";
    const out = checkSourceRules(src, 'process');
    expect(out.map(v => src.slice(v.from, v.to))).toEqual(['import', 'require(', "from '"]);
    expect(out.every(v => v.rule === 'forbidden')).toBe(true);
  });

  it('requires the top-level declaration for the mode', () => {
    const out = checkSourceRules('const process = (row) => null;', 'process');
    expect(out).toEqual([expect.objectContaining({ rule: 'missing-function', from: 0, to: 0 })]);
    expect(checkSourceRules('function process(row) {}', 'classify')[0]?.message).toContain('function classify');
  });

  it('flags the tail beyond the size cap', () => {
    const src = `function process(row) {}\n${'x'.repeat(MAX_SOURCE_CHARS)}`;
    expect(checkSourceRules(src, 'process')[0]).toMatchObject({ rule: 'too-large', from: MAX_SOURCE_CHARS, to: src.length });
  });
});
