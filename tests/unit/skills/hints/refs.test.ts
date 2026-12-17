import { describe, expect, it } from 'vitest';
import {
  MAX_BODY_CHARS,
  MAX_GLOB_EXPANSIONS,
  braceExpansionBound,
  compileGlob,
  extractRefs,
  resolveRefs,
  toolToken,
} from '../../../../src/services/skills/hints/refs.js';

describe('extractRefs', () => {
  it('reads frontmatter tools as an array', () => {
    expect(extractRefs({ tools: ['grafana__query', 'vault__read'] }, '')).toEqual({
      exact: ['grafana__query', 'vault__read'],
      globs: [],
    });
  });

  it('reads allowed-tools as a comma or space separated string and splits globs', () => {
    const refs = extractRefs({ 'allowed-tools': 'argocd__list, vault__* gh__run' }, '');
    expect([...refs.exact].sort()).toEqual(['argocd__list', 'gh__run']);
    expect(refs.globs).toEqual(['vault__*']);
  });

  it('finds ns__tool tokens in the body', () => {
    const refs = extractRefs({}, 'Use `grafana__query_loki`, then (vault__read). Not a__ or __b. End with gh__run.');
    expect([...refs.exact].sort()).toEqual(['gh__run', 'grafana__query_loki', 'vault__read']);
  });

  it('ignores non-string frontmatter values', () => {
    expect(extractRefs({ tools: 42, 'allowed-tools': { a: 1 } }, '')).toEqual({ exact: [], globs: [] });
  });

  it('scans a maximal run of name characters in linear time', () => {
    const start = performance.now();
    const refs = extractRefs({}, 'a'.repeat(MAX_BODY_CHARS));
    expect(performance.now() - start).toBeLessThan(500);
    expect(refs).toEqual({ exact: [], globs: [] });
  });

  it('strips a client-side mcp__<server>__ prefix', () => {
    const refs = extractRefs({}, 'Call mcp__splicedock__vault__read, then mcp__x__gh__run.');
    expect([...refs.exact].sort()).toEqual(['gh__run', 'vault__read']);
  });

  it('marks a body past the scan limit as truncated', () => {
    expect(extractRefs({}, `${'x '.repeat(MAX_BODY_CHARS / 2)}vault__read`).truncated).toBe(true);
    expect(extractRefs({}, 'vault__read').truncated).toBeUndefined();
  });
});

describe('toolToken', () => {
  it('drops leading punctuation and a trailing sentence dot', () => {
    expect(toolToken('..vault__read.')).toBe('vault__read');
    expect(toolToken('a__')).toBeUndefined();
    expect(toolToken('__b')).toBeUndefined();
    expect(toolToken('plain')).toBeUndefined();
  });
});

describe('compileGlob', () => {
  it('rejects a brace bomb before compiling it', () => {
    const start = performance.now();
    expect(compileGlob('{a,b}'.repeat(18))).toBeUndefined();
    expect(performance.now() - start).toBeLessThan(50);
    expect(braceExpansionBound('{a,b}'.repeat(18))).toBeGreaterThan(MAX_GLOB_EXPANSIONS);
  });

  it('rejects an over-long glob and accepts ordinary ones', () => {
    expect(compileGlob(`${'x'.repeat(300)}*`)).toBeUndefined();
    expect(compileGlob('grafana__{query,alerts}')?.match('grafana__query')).toBe(true);
    expect(braceExpansionBound('vault__*')).toBe(1);
    expect(braceExpansionBound('\\{a,b\\}')).toBe(1);
  });
});

describe('resolveRefs', () => {
  const names = ['grafana__query', 'grafana__alerts', 'vault__read'];

  it('matches exact names only against the registry', () => {
    expect(resolveRefs({ exact: ['vault__read', 'nope__tool'], globs: [] }, names)).toEqual(['vault__read']);
  });

  it('expands globs against registry tool names, sorted and unique', () => {
    expect(resolveRefs({ exact: ['grafana__query'], globs: ['grafana__*'] }, names)).toEqual(['grafana__alerts', 'grafana__query']);
  });

  it('skips a rejected glob and keeps the rest', () => {
    expect(resolveRefs({ exact: [], globs: ['{a,b}'.repeat(18), 'vault__*'] }, names)).toEqual(['vault__read']);
  });
});
