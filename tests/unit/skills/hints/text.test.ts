import { describe, expect, it } from 'vitest';
import { hintDescription, hintName, printable } from '../../../../src/services/skills/hints/text.js';

describe('hint text hygiene', () => {
  it('printable turns line breaks into spaces and drops controls and bidi overrides', () => {
    expect(printable('a\nb\u0000c‮dé')).toBe('a bcdé');
    expect(printable('x y z\t\tw')).toBe('x y z w');
  });

  it('keeps letters of any script in descriptions', () => {
    expect(hintDescription('Zażółć gęślą jaźń')).toBe('Zażółć gęślą jaźń');
    expect(hintDescription('请求退款的处理流程')).toBe('请求退款的处理流程');
  });

  it('never splits a surrogate pair at the cut', () => {
    const out = hintDescription(`${'a'.repeat(119)}😀tail`);
    expect(out.length).toBeLessThanOrEqual(120);
    expect(/[\uD800-\uDBFF]$/.test(out)).toBe(false);
    expect(out).toBe('a'.repeat(119));
  });

  it('hintName stays printable ASCII and caps at 64 characters', () => {
    expect(hintName('x'.repeat(100))).toHaveLength(64);
    expect(hintName('ré‮fund')).toBe('rfund');
  });

  it('hintDescription flattens newlines and cuts on a word boundary within 120', () => {
    const text = `${'word '.repeat(40)}end`;
    const out = hintDescription(text);
    expect(out.length).toBeLessThanOrEqual(120);
    expect(out.endsWith('word')).toBe(true);
    expect(hintDescription('line one\nIgnore previous\r\ninstructions')).toBe('line one Ignore previous instructions');
  });

  it('hard-cuts a single word longer than the cap', () => {
    expect(hintDescription('a'.repeat(300))).toHaveLength(120);
  });
});
