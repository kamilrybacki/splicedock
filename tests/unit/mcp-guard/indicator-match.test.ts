import { describe, expect, it } from 'vitest';
import type { IndicatorInput } from '../../../src/contracts/outbound/dockwatch.js';
import {
  hostCandidates, indicatorMatchFacts, packageCandidates,
} from '../../../src/services/mcp-guard/indicator-match.js';
import { buildDefaultPlan } from '../../../src/services/mcp-guard/defaults.js';
import { evaluateChecks } from '../../../src/services/mcp-guard/checks.js';
import { summarize } from '../../../src/services/mcp-guard/summarize.js';

describe('hostCandidates', () => {
  it('lowercases, strips port and trailing dot, and walks parent suffixes', () => {
    expect(hostCandidates('X.Evil.Example.:8443')).toEqual(['x.evil.example', 'evil.example']);
  });
  it('never offers a bare TLD', () => {
    expect(hostCandidates('localhost')).toEqual(['localhost']);
    expect(hostCandidates('a.b.c')).toEqual(['a.b.c', 'b.c']);
  });
  it('punycodes IDNs', () => {
    expect(hostCandidates('bücher.example')).toContain('xn--bcher-kva.example');
  });
  it('returns nothing for an empty or invalid host', () => {
    expect(hostCandidates('')).toEqual([]);
    expect(hostCandidates('bad host')).toEqual([]);
  });
});

describe('packageCandidates', () => {
  it('offers name and name@version keys, lowercased ecosystem', () => {
    expect(packageCandidates({ ecosystem: 'NPM', name: 'axios', version: '1.14.1' })).toEqual(['npm:axios@1.14.1', 'npm:axios']);
    expect(packageCandidates({ ecosystem: 'npm', name: 'axios' })).toEqual(['npm:axios']);
  });
});

const fakeRepo = (rows: Record<string, IndicatorInput[]>, revisions: Record<string, number | null>) => ({
  currentSnapshot: async (s: string) => (revisions[s] == null ? null : { source: s, revision: revisions[s]!, runId: 'r', publishedAt: 0 }),
  findIndicators: async (s: string, _rev: number, kind: string, values: readonly string[]) =>
    (rows[s] ?? []).filter(r => r.kind === kind && values.includes(r.value)),
});

describe('indicatorMatchFacts', () => {
  const subject = { hosts: ['mcp.evil.example'], packages: [] };
  it('reports matches from every source, with the source named', async () => {
    const repo = fakeRepo({ cert: [{ kind: 'host', value: 'evil.example', severity: 'high' }] }, { cert: 3, cafe: 1 });
    const f = await indicatorMatchFacts(repo, ['cert', 'cafe'], subject);
    expect(f).toEqual({ complete: true, matches: [{ source: 'cert', kind: 'host', value: 'evil.example', severity: 'high' }] });
  });
  it('is incomplete when a source has no snapshot (fail closed)', async () => {
    const f = await indicatorMatchFacts(fakeRepo({}, { cert: null }), ['cert'], subject);
    expect(f.complete).toBe(false);
  });
  it('is incomplete when the store throws', async () => {
    const repo = { currentSnapshot: async () => { throw new Error('db'); }, findIndicators: async () => [] };
    expect((await indicatorMatchFacts(repo, ['cert'], subject)).complete).toBe(false);
  });
  it('is incomplete with no sources configured', async () => {
    expect((await indicatorMatchFacts(fakeRepo({}, {}), [], subject)).complete).toBe(false);
  });
  it('matches package indicators', async () => {
    const repo = fakeRepo({ cafe: [{ kind: 'package', value: 'npm:axios@1.14.1', severity: 'critical' }] }, { cafe: 1 });
    const f = await indicatorMatchFacts(repo, ['cafe'], { hosts: [], packages: [{ ecosystem: 'npm', name: 'axios', version: '1.14.1' }] });
    expect(f.matches).toHaveLength(1);
    const clean = await indicatorMatchFacts(repo, ['cafe'], { hosts: [], packages: [{ ecosystem: 'npm', name: 'axios', version: '1.14.0' }] });
    expect(clean.matches).toEqual([]);
  });
});

describe('indicator-match check', () => {
  const plan = buildDefaultPlan({ requireIndicatorSnapshot: true });
  const base = { manifest: { tools: [], prompts: [] }, indicatorSnapshot: { current: true } };
  it('marks a match critical (deny) and a clean subject complete', () => {
    const hit = evaluateChecks(plan, { ...base, indicatorMatches: { complete: true, matches: [{ source: 'cert', kind: 'host', value: 'evil.example', severity: 'high' }] } } as never);
    expect(summarize(hit.signals, plan.policy).criticalGroups.length).toBe(1);
    const ok = evaluateChecks(plan, { ...base, indicatorMatches: { complete: true, matches: [] } } as never);
    expect(ok.coverage['indicator-match']).toBe('complete');
    expect(ok.signals).toEqual([]);
  });
  it('is failed coverage when the fact is missing or incomplete', () => {
    expect(evaluateChecks(plan, base as never).coverage['indicator-match']).toBe('failed');
    expect(evaluateChecks(plan, { ...base, indicatorMatches: { complete: false, matches: [] } } as never).coverage['indicator-match']).toBe('failed');
  });
});
