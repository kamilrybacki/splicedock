import { describe, expect, it } from 'vitest';
import { hintDescription, hintName, printable } from '../../../../src/services/skills/hints/text.js';

describe('hint text hygiene', () => {
  it('printable drops newlines, controls and non-ASCII', () => {
    expect(printable('a\nb\u0000c‮dé')).toBe('abcd');
  });

  it('hintName caps at 64 characters', () => {
    expect(hintName('x'.repeat(100))).toHaveLength(64);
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
