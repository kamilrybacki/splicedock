import { describe, expect, it } from 'vitest';
import { mapRow } from '../../../src/services/dockwatch-sources/map.js';
import type { SourceDefinition } from '../../../src/services/dockwatch-sources/definition.js';

type Mapping = SourceDefinition['mapping'];
const m = (mapping: Partial<Mapping> & Pick<Mapping, 'kind' | 'value'>): Mapping =>
  ({ transform: 'none', ...mapping }) as Mapping;

describe('mapRow: hosts', () => {
  it('lowercases and normalizes a host', () => {
    expect(mapRow(m({ kind: 'host', value: '$.domain', transform: 'lowercase' }), { domain: 'Evil.Example.COM' }))
      .toEqual({ kind: 'host', value: 'evil.example.com', attributes: {} });
  });

  it('extracts the hostname from a full url', () => {
    const row = { url: 'https://Evil.Example.com:8443/path?q=1#frag' };
    expect(mapRow(m({ kind: 'host', value: '$.url', transform: 'url-host' }), row)?.value).toBe('evil.example.com');
  });

  it('accepts a bare host under url-host', () => {
    expect(mapRow(m({ kind: 'host', value: '$.h', transform: 'url-host' }), { h: 'Evil.Example.COM' })?.value)
      .toBe('evil.example.com');
  });

  it('accepts an IPv4 address', () => {
    expect(mapRow(m({ kind: 'host', value: '$' }), '203.0.113.7')?.value).toBe('203.0.113.7');
  });

  it('drops unusable hosts', () => {
    for (const bad of ['not a host', 'nodots', '', 'http://x y', 'a/b', 42, null]) {
      expect(mapRow(m({ kind: 'host', value: '$' }), bad)).toBeNull();
    }
  });

  it('drops a row whose value path is missing', () => {
    expect(mapRow(m({ kind: 'host', value: '$.missing' }), {})).toBeNull();
  });
});

describe('mapRow: packages', () => {
  it('lowercases the ecosystem and keeps the name', () => {
    expect(mapRow(m({ kind: 'package', value: '$.p' }), { p: 'PyPI:Requests' })?.value).toBe('pypi:Requests');
  });

  it('accepts ecosystem:name@version including scoped names', () => {
    expect(mapRow(m({ kind: 'package', value: '$' }), 'npm:left-pad@1.0.0')?.value).toBe('npm:left-pad@1.0.0');
    expect(mapRow(m({ kind: 'package', value: '$' }), 'npm:@Scope/Pkg@1.2.3')?.value).toBe('npm:@Scope/Pkg@1.2.3');
  });

  it('drops malformed package values', () => {
    for (const bad of ['no-colon', ':name', 'npm:', 'npm:name@', 'npm:na me', 'npm: name']) {
      expect(mapRow(m({ kind: 'package', value: '$' }), bad)).toBeNull();
    }
  });
});

describe('mapRow: externalId and attributes', () => {
  it('includes a string externalId and omits non-strings', () => {
    const withId = mapRow(m({ kind: 'host', value: '$.d', externalId: '$.id' }), { d: 'a.example', id: 'ID-1' });
    expect(withId?.externalId).toBe('ID-1');
    const numberId = mapRow(m({ kind: 'host', value: '$.d', externalId: '$.id' }), { d: 'a.example', id: 7 });
    expect(numberId?.externalId).toBeUndefined();
  });

  it('keeps only string attributes, truncated to 200 characters', () => {
    const row = { d: 'a.example', family: 'x'.repeat(250), score: 5 };
    const rec = mapRow(m({ kind: 'host', value: '$.d', attributes: { family: '$.family', score: '$.score' } }), row);
    expect(rec?.attributes).toEqual({ family: 'x'.repeat(200) });
  });

  it('does not let a prototype key through attributes', () => {
    const attributes = JSON.parse('{"__proto__":"$.d"}') as Record<string, string>;
    const rec = mapRow(m({ kind: 'host', value: '$.d', attributes }), { d: 'a.example' });
    expect(rec?.attributes).toEqual({});
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('returns empty attributes when none are mapped', () => {
    expect(mapRow(m({ kind: 'host', value: '$' }), 'a.example')?.attributes).toEqual({});
  });
});
