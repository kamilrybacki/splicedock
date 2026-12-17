import { describe, expect, it } from 'vitest';
import { canonicalize, CanonicalizeError } from '../../../src/services/mcp-guard/canonical.js';
import {
  advanceGeneration,
  manifestDigest,
  sha256Hex,
  subjectDigest,
} from '../../../src/services/mcp-guard/digest.js';

describe('canonicalize (RFC 8785)', () => {
  it('sorts object keys by UTF-16 code units, recursively', () => {
    expect(canonicalize({ b: 1, a: { d: 1, c: 2 } })).toBe('{"a":{"c":2,"d":1},"b":1}');
    // U+10000 (surrogate pair D800 DC00) sorts before U+FFFD by code unit.
    expect(canonicalize({ '�': 1, '\u{10000}': 2 })).toBe('{"\u{10000}":2,"�":1}');
  });

  it('preserves array order', () => {
    expect(canonicalize([3, 1, 2])).toBe('[3,1,2]');
  });

  it('serialises numbers per ECMAScript Number::toString', () => {
    expect(canonicalize([0, -0, 1e21, 1e-7, 4.5, 100, 1.0])).toBe('[0,0,1e+21,1e-7,4.5,100,1]');
  });

  it('escapes strings minimally', () => {
    expect(canonicalize('a"b\\c\n\u0001\u007f')).toBe('"a\\"b\\\\c\\n\\u0001\u007f"');
  });

  it('rejects non-JSON values', () => {
    for (const bad of [NaN, Infinity, undefined, () => 1, 1n, Symbol('x')]) {
      expect(() => canonicalize(bad as unknown)).toThrow(CanonicalizeError);
    }
    expect(() => canonicalize({ a: undefined })).toThrow(CanonicalizeError);
  });

  it('rejects lone surrogates and cycles', () => {
    expect(() => canonicalize('\uD800')).toThrow(CanonicalizeError);
    expect(() => canonicalize({ '\uDC00': 1 })).toThrow(CanonicalizeError);
    const cyc: Record<string, unknown> = {};
    cyc.self = cyc;
    expect(() => canonicalize(cyc)).toThrow(CanonicalizeError);
  });

  it('rejects non-plain objects and bounds depth', () => {
    expect(() => canonicalize(new Date())).toThrow(CanonicalizeError);
    let deep: unknown = 1;
    for (let i = 0; i < 200; i++) deep = [deep];
    expect(() => canonicalize(deep)).toThrow(CanonicalizeError);
  });

  it('does not treat __proto__ as special', () => {
    const o = JSON.parse('{"__proto__":1,"a":2}') as unknown;
    expect(canonicalize(o)).toBe('{"__proto__":1,"a":2}');
  });
});

describe('manifestDigest', () => {
  const tool = (name: string, enumVals: string[]) => ({
    name,
    description: 'd',
    inputSchema: { type: 'object', properties: { m: { enum: enumVals } } },
  });

  it('is independent of key order and of tool/prompt page order', () => {
    const a = manifestDigest({ tools: [tool('a', ['x']), tool('b', ['y'])], prompts: [] });
    const b = manifestDigest({
      tools: [{ ...tool('b', ['y']) }, JSON.parse(JSON.stringify(tool('a', ['x'])))],
      prompts: [],
    });
    expect(a).toBe(b);
  });

  it('preserves nested array order (enum order matters)', () => {
    const a = manifestDigest({ tools: [tool('a', ['x', 'y'])], prompts: [] });
    const b = manifestDigest({ tools: [tool('a', ['y', 'x'])], prompts: [] });
    expect(a).not.toBe(b);
  });

  it('changes when a visible enum value changes', () => {
    const a = manifestDigest({ tools: [tool('a', ['x'])], prompts: [] });
    const b = manifestDigest({ tools: [tool('a', ['x', 'z'])], prompts: [] });
    expect(a).not.toBe(b);
  });

  it('rejects duplicate names within a list', () => {
    expect(() => manifestDigest({ tools: [tool('a', []), tool('a', [])], prompts: [] })).toThrow(
      CanonicalizeError,
    );
  });

  it('is versioned and prefixed', () => {
    expect(manifestDigest({ tools: [], prompts: [] })).toMatch(/^mcp-manifest\/1:sha256:[0-9a-f]{64}$/);
  });
});

describe('subjectDigest', () => {
  const base = {
    identity: { driver: 'mcp_proxy', endpoint: 'https://x.example/mcp', profile: 'p' },
    capabilities: { protocol: '2025-11-25', manifest: 'mcp-manifest/1:sha256:aa' },
    execution: { kind: 'remote', evidence: 'absent' },
    policy: { guard: 'standard', canonicalization: 1 },
  };

  it('is stable and key-order independent', () => {
    const reordered = {
      policy: base.policy,
      execution: base.execution,
      capabilities: { manifest: base.capabilities.manifest, protocol: base.capabilities.protocol },
      identity: base.identity,
    };
    expect(subjectDigest(base)).toBe(subjectDigest(reordered));
  });

  it('changes when any section changes', () => {
    const d = subjectDigest(base);
    expect(subjectDigest({ ...base, policy: { ...base.policy, guard: 'untrusted' } })).not.toBe(d);
    expect(subjectDigest({ ...base, identity: { ...base.identity, profile: 'q' } })).not.toBe(d);
  });
});

describe('sha256Hex', () => {
  it('matches the known vector for "abc"', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('advanceGeneration', () => {
  it('increments on revoke and subject change, never decreases', () => {
    const s0 = { generation: 12, subject: 'a', admitted: true };
    const s1 = advanceGeneration(s0, { type: 'revoke' });
    expect(s1).toEqual({ generation: 13, subject: 'a', admitted: false });
    const s2 = advanceGeneration(s1, { type: 'subject-changed', subject: 'b' });
    expect(s2).toEqual({ generation: 14, subject: 'b', admitted: false });
    expect(s0.generation).toBe(12);
  });

  it('reapproval creates a new generation and admits', () => {
    const s = advanceGeneration({ generation: 13, subject: 'a', admitted: false }, { type: 'admit' });
    expect(s).toEqual({ generation: 14, subject: 'a', admitted: true });
  });

  it('an identical subject observation does not advance', () => {
    const s0 = { generation: 3, subject: 'a', admitted: true };
    expect(advanceGeneration(s0, { type: 'subject-changed', subject: 'a' })).toEqual(s0);
  });
});
