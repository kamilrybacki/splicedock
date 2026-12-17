import { describe, expect, it } from 'vitest';
import { aggregate, worstLabel } from '../../../src/services/dockwatch-sources/aggregate.js';
import type { Label } from '../../../src/services/dockwatch-sources/definition.js';

describe('worstLabel', () => {
  it('orders malicious > suspicious > informational', () => {
    expect(worstLabel('informational', 'suspicious')).toBe('suspicious');
    expect(worstLabel('suspicious', 'malicious')).toBe('malicious');
    expect(worstLabel('informational', 'malicious')).toBe('malicious');
    expect(worstLabel('malicious', 'informational')).toBe('malicious');
    expect(worstLabel('suspicious', 'suspicious')).toBe('suspicious');
  });

  it('ranks ignore and unknown below informational', () => {
    expect(worstLabel('unknown', 'informational')).toBe('informational');
    expect(worstLabel('ignore', 'suspicious')).toBe('suspicious');
    expect(worstLabel('ignore', 'unknown')).toBe('unknown');
  });
});

describe('aggregate', () => {
  it('keeps one entry per kind:value with the worst label, sorted by kind then value', () => {
    const out = aggregate([
      { kind: 'package', value: 'npm:x', label: 'informational' },
      { kind: 'host', value: 'b.example', label: 'suspicious' },
      { kind: 'host', value: 'a.example', label: 'informational' },
      { kind: 'host', value: 'b.example', label: 'malicious' },
      { kind: 'host', value: 'a.example', label: 'suspicious' },
    ]);
    expect(out).toEqual([
      { kind: 'host', value: 'a.example', severity: 'suspicious' },
      { kind: 'host', value: 'b.example', severity: 'malicious' },
      { kind: 'package', value: 'npm:x', severity: 'informational' },
    ]);
  });

  it('drops ignore and unknown labels', () => {
    const out = aggregate([
      { kind: 'host', value: 'a.example', label: 'ignore' },
      { kind: 'host', value: 'b.example', label: 'unknown' },
      { kind: 'host', value: 'c.example', label: 'informational' },
    ]);
    expect(out).toEqual([{ kind: 'host', value: 'c.example', severity: 'informational' }]);
  });

  it('does not conflate kinds with the same value', () => {
    const out = aggregate([
      { kind: 'host', value: 'x', label: 'malicious' },
      { kind: 'package', value: 'x', label: 'informational' },
    ]);
    expect(out).toEqual([
      { kind: 'host', value: 'x', severity: 'malicious' },
      { kind: 'package', value: 'x', severity: 'informational' },
    ]);
  });

  it('is deterministic regardless of input order', () => {
    const labels: Label[] = ['informational', 'suspicious', 'malicious', 'ignore', 'unknown'];
    const base = [
      { kind: 'host', value: 'a.example', label: labels[0] },
      { kind: 'host', value: 'b.example', label: labels[1] },
      { kind: 'host', value: 'b.example', label: labels[2] },
      { kind: 'package', value: 'npm:z@1', label: labels[1] },
      { kind: 'host', value: 'c.example', label: labels[3] },
      { kind: 'package', value: 'npm:z@1', label: labels[4] },
    ];
    const expected = aggregate(base);
    const permutations = [base, [...base].reverse(), [base[3], base[0], base[5], base[2], base[4], base[1]]];
    for (const records of permutations) expect(aggregate(records)).toEqual(expected);
  });

  it('returns an empty list for no records', () => {
    expect(aggregate([])).toEqual([]);
  });
});
