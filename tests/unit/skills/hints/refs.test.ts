import { describe, expect, it } from 'vitest';
import { extractRefs, resolveRefs } from '../../../../src/services/skills/hints/refs.js';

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
});

describe('resolveRefs', () => {
  const names = ['grafana__query', 'grafana__alerts', 'vault__read'];

  it('matches exact names only against the registry', () => {
    expect(resolveRefs({ exact: ['vault__read', 'nope__tool'], globs: [] }, names)).toEqual(['vault__read']);
  });

  it('expands globs against registry tool names, sorted and unique', () => {
    expect(resolveRefs({ exact: ['grafana__query'], globs: ['grafana__*'] }, names)).toEqual(['grafana__alerts', 'grafana__query']);
  });
});
