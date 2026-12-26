import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DockwatchSourcesRepository, SourceMode, SourceVersionRow } from '../../../src/contracts/outbound/dockwatch-sources.js';
import { compileProcessor } from '../../../src/services/dockwatch-sources/adapters/transpile.js';
import { parseSourceDefinition } from '../../../src/services/dockwatch-sources/definition.js';
import { FEATURED_AUTHOR, FEATURED_SOURCES, activateFeatured, featuredSource, updateFeatured } from '../../../src/services/dockwatch-sources/featured.js';
import { createCustomSourceProvider } from '../../../src/services/dockwatch-sources/provider.js';

const miswires = featuredSource('miswires')!;

type Compiled = Extract<Awaited<ReturnType<typeof compileProcessor>>, { ok: true }>;

describe('the definition of Miswires', () => {
  let sandbox: Compiled['sandbox'];
  beforeAll(async () => {
    const compiled = await compileProcessor(miswires.definition.process!.source);
    if (!compiled.ok) throw new Error(compiled.error);
    ({ sandbox } = compiled);
  });
  afterAll(() => sandbox.dispose());

  const read = async (...rows: unknown[]): Promise<string[]> => {
    const provider = createCustomSourceProvider({
      definition: miswires.definition, process: sandbox.process,
      fetchText: async () => rows.map((row) => JSON.stringify(row)).join('\n'),
    });
    return (await provider.fetchFeed({ cursor: null })).indicators.map(({ kind, value, severity }) => `${kind} ${value} ${severity}`).sort();
  };
  const entry = (source: Record<string, unknown>, more: Record<string, unknown> = {}, concealment = ['undisclosed']) =>
    ({ id: 'x_MISWIRE-2026-0001', summary: 'x', database_specific: { source, concealment }, ...more });

  it('is valid and complete, so the stored text is the same after parsing', () => {
    const parsed = parseSourceDefinition(miswires.definition);
    expect(parsed).toEqual({ ok: true, value: miswires.definition });
    expect(JSON.stringify(parsed.ok && parsed.value)).toBe(JSON.stringify(miswires.definition));
    expect(new URL(miswires.definition.fetch.url).host).toBe(new URL(miswires.homepage).host);
  });

  it('lists each version of a package, and its name when the package itself is malicious', async () => {
    expect(await read(entry({ type: 'package', ecosystem: 'npm', name: '@evil/mcp', versions: ['1.0.0', '1.0.1'] }))).toEqual([
      'package npm:@evil/mcp suspicious', 'package npm:@evil/mcp@1.0.0 malicious', 'package npm:@evil/mcp@1.0.1 malicious',
    ]);
    expect(await read(entry({ type: 'package', ecosystem: 'PyPI', name: 'Evil_Tool.x', versions: ['3'] }))).toEqual([
      'package pypi:evil-tool-x suspicious', 'package pypi:evil-tool-x@3 malicious',
    ]);
  });

  it('never lists the bare name of a real project that somebody altered', async () => {
    const altered = entry({ type: 'package', ecosystem: 'npm', name: 'good-mcp', versions: ['2.0.1'] }, {}, ['changed-after-publication']);
    expect(await read(altered)).toEqual(['package npm:good-mcp@2.0.1 malicious']);
  });

  it('keeps every version within the limit of a row', async () => {
    const versions = Array.from({ length: 300 }, (_, n) => `1.0.${n}`);
    expect(await read(entry({ type: 'package', ecosystem: 'npm', name: 'many', versions }))).toHaveLength(251);
  });

  it('lists repositories, listings and sites', async () => {
    expect(await read(
      entry({ type: 'git', repo: 'https://github.com/Mallory/Skills.Kit' }),
      entry({ type: 'git', repo: 'https://github.com/mallory/pinned', commit: 'a'.repeat(40) }),
      entry({ type: 'git', repo: 'https://github.com/acme/one-bad-directory', path: 'skills/x' }),
      entry({ type: 'git', repo: 'https://github.com/acme/repaired', commit: 'a'.repeat(40), fixed_commit: 'b'.repeat(40) }),
      entry({ type: 'marketplace', marketplace: 'clawhub', name: 'Mallory/pdf-helper' }),
      entry({ type: 'website', url: 'https://evil.surge.sh', observed_at: '2026-12-22T00:00:00Z' }),
      entry({ type: 'endpoint', url: 'https://mcp.evil.example/mcp', observed_at: '2026-12-22T00:00:00Z' }),
    )).toEqual([
      'host evil.surge.sh malicious',
      'host mcp.evil.example malicious',
      'package clawhub:mallory/pdf-helper malicious',
      'package github:acme/one-bad-directory suspicious',
      'package github:acme/repaired suspicious',
      'package github:mallory/pinned malicious',
      'package github:mallory/skills.kit malicious',
    ]);
  });

  it('skips withdrawn entries, shared hosts and what it does not know', async () => {
    expect(await read(
      entry({ type: 'git', repo: 'https://github.com/alice/fine' }, { withdrawn: '2026-12-24T00:00:00Z' }),
      entry({ type: 'endpoint', url: 'https://hosting.example/users/mallory/mcp', observed_at: 'x' }),
      entry({ type: 'website', url: 'https://hosting.example/mallory', observed_at: 'x' }),
      entry({ type: 'git', repo: 'https://git.example/mallory/kit' }),
      entry({ type: 'something-new', id: 1 }),
      entry({ type: 'package' }), // throws in the sandbox: only this row is lost
      { id: 'no details' }, null, 'text',
      entry({ type: 'marketplace', marketplace: 'clawhub', name: 'mallory/last' }),
    )).toEqual(['package clawhub:mallory/last malicious']);
  });
});

describe('switching a featured source on', () => {
  function repository(author?: string, definitionJson = '{"old":true}', mode: SourceMode = 'audit', on = true) {
    const versions: SourceVersionRow[] = author === undefined ? [] : [{ id: 'miswires', version: 1, definitionJson, createdAt: 1, createdBy: author }];
    const state = { active: author !== undefined && on ? 1 : null as number | null };
    const repo: Pick<DockwatchSourcesRepository, 'listVersions' | 'saveVersion' | 'activate' | 'getState' | 'getVersion'> = {
      listVersions: async (_id, limit) => [...versions].reverse().slice(0, limit),
      saveVersion: vi.fn(async (id: string, json: string, createdBy: string, createdAt: number) => {
        versions.push({ id, version: versions.length + 1, definitionJson: json, createdAt, createdBy });
        return versions.length;
      }),
      activate: vi.fn(async (_id: string, version: number) => { state.active = version; return true; }),
      getState: async (id) => (versions.length === 0 ? null : { id, activeVersion: state.active, mode, updatedAt: 1 }),
      getVersion: async (_id, version) => versions.find((v) => v.version === version) ?? null,
    };
    return { repo, versions, state };
  }

  it('stores its definition once', async () => {
    const { repo, versions, state } = repository();
    await activateFeatured(repo, miswires, 5);
    state.active = null; // switched off
    await activateFeatured(repo, miswires, 6);
    expect(versions).toEqual([{ id: 'miswires', version: 1, definitionJson: JSON.stringify(miswires.definition), createdAt: 5, createdBy: FEATURED_AUTHOR }]);
    expect(state.active).toBe(1);
  });

  it('replaces the definition of another release or another person', async () => {
    const { repo, versions, state } = repository('someone');
    await activateFeatured(repo, miswires, 5);
    expect(versions.map((v) => v.createdBy)).toEqual(['someone', FEATURED_AUTHOR]);
    expect(state.active).toBe(2);
  });

  it('gets the definition of a new release at the start, but only while it is on and built in', async () => {
    const old = repository(FEATURED_AUTHOR);
    expect(await updateFeatured(old.repo, 9)).toEqual(['miswires']);
    expect(old.state.active).toBe(2);
    expect(await updateFeatured(old.repo, 10)).toEqual([]);
    expect(old.versions).toHaveLength(2);

    for (const { repo } of [repository(), repository(FEATURED_AUTHOR, '{}', 'audit', false), repository('config'), repository('admin')]) {
      expect(await updateFeatured(repo, 9)).toEqual([]);
      expect(repo.saveVersion).not.toHaveBeenCalled();
      expect(repo.activate).not.toHaveBeenCalled();
    }
  });

  it('knows its sources by id', () => {
    expect(FEATURED_SOURCES.map(({ definition }) => definition.id)).toEqual(['miswires']);
    expect(featuredSource('threatcafe')).toBeUndefined();
  });
});
