import { describe, expect, it, vi } from 'vitest';

import type {
  DockwatchSourcesRepository,
  SourceMode,
  SourceStateRow,
  SourceVersionRow,
} from '../../../src/contracts/outbound/dockwatch-sources.js';
import type { Label } from '../../../src/services/dockwatch-sources/definition.js';
import {
  createCustomSourceRegistry,
  type CustomSourceRegistryDeps,
} from '../../../src/dockwatch-custom-sources.js';

function makeRepo() {
  const versions = new Map<string, SourceVersionRow[]>();
  const states = new Map<string, SourceStateRow>();
  let failListStates = false;
  const repo: DockwatchSourcesRepository = {
    async saveVersion(id, definitionJson, createdBy, now) {
      const list = versions.get(id) ?? [];
      const version = list.length + 1;
      list.push({ id, version, definitionJson, createdAt: now, createdBy });
      versions.set(id, list);
      if (!states.has(id)) states.set(id, { id, activeVersion: null, mode: 'audit', updatedAt: now });
      return version;
    },
    async getVersion(id, version) {
      return versions.get(id)?.find((v) => v.version === version) ?? null;
    },
    async listVersions(id, limit) {
      return [...(versions.get(id) ?? [])].reverse().slice(0, limit);
    },
    async getState(id) {
      return states.get(id) ?? null;
    },
    async listStates() {
      if (failListStates) throw new Error('db down');
      return [...states.values()].sort((a, b) => a.id.localeCompare(b.id));
    },
    async activate(id, version) {
      const state = states.get(id);
      if (!state) return false;
      if (!(versions.get(id) ?? []).some((v) => v.version === version)) return false;
      states.set(id, { ...state, activeVersion: version });
      return true;
    },
    async deactivate(id) {
      const state = states.get(id);
      if (!state) return false;
      states.set(id, { ...state, activeVersion: null });
      return true;
    },
    async setMode(id: string, mode: SourceMode) {
      const state = states.get(id);
      if (!state) return false;
      states.set(id, { ...state, mode });
      return true;
    },
  };
  return { repo, setFailListStates: (v: boolean) => { failListStates = v; } };
}

function defJson(id: string, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    apiVersion: 'dockwatch.splicedock/v1',
    id,
    title: id,
    fetch: { url: 'https://example.org/feed.txt' },
    parser: { type: 'text' },
    mapping: { kind: 'host', value: '$' },
    ...overrides,
  });
}

const CLASSIFY = { language: 'ts', source: 'function classify(r) { return "malicious"; }' };

function okCompile(label: Label, onDispose: () => void): CustomSourceRegistryDeps['compile'] {
  return async (_ts: string) => ({ ok: true as const, sandbox: { classify: (_r: unknown) => label, dispose: onDispose } });
}

async function activeSource(repo: DockwatchSourcesRepository, id: string, json: string): Promise<void> {
  const version = await repo.saveVersion(id, json, 'op', 1);
  await repo.activate(id, version, 1);
}

const registryDeps = (repo: DockwatchSourcesRepository, extra: Partial<CustomSourceRegistryDeps> = {}): CustomSourceRegistryDeps => ({
  repo,
  fetchText: async () => 'a.example\n',
  compile: okCompile('malicious', () => undefined),
  ...extra,
});

describe('createCustomSourceRegistry', () => {
  it('forwards fetch.maxVanishFraction to built providers (plain and classified)', async () => {
    const { repo } = makeRepo();
    await activeSource(repo, 'plain-src', defJson('plain-src', { fetch: { url: 'https://example.org/a.txt', maxVanishFraction: 0.8 } }));
    await activeSource(repo, 'cls-src', defJson('cls-src', { fetch: { url: 'https://example.org/b.txt', maxVanishFraction: 1 }, classify: CLASSIFY }));
    const reg = createCustomSourceRegistry(registryDeps(repo));
    await reg.reconcile();
    const bySource = new Map(reg.providers().map(p => [p.source, p]));
    expect(bySource.get('custom:plain-src')?.maxVanishFraction).toBe(0.8);
    expect(bySource.get('custom:cls-src')?.maxVanishFraction).toBe(1);
  });

  it('keeps the last good provider when a new version fails to parse', async () => {
    const { repo } = makeRepo();
    await activeSource(repo, 'my-list', defJson('my-list'));
    const onIssue = vi.fn();
    const reg = createCustomSourceRegistry(registryDeps(repo, { onIssue }));
    await reg.reconcile();
    const first = reg.providers()[0];
    expect(first).toBeDefined();

    const v2 = await repo.saveVersion('my-list', '{not json', 'op', 2);
    await repo.activate('my-list', v2, 2);
    const result = await reg.reconcile();

    expect(reg.providers()[0]).toBe(first);
    expect(result.changed).toBe(false);
    expect(onIssue).toHaveBeenCalledTimes(1);
    expect(onIssue).toHaveBeenCalledWith('my-list', 'invalid-definition');
  });

  it('replaces provider identity on a version bump', async () => {
    const { repo } = makeRepo();
    await activeSource(repo, 'my-list', defJson('my-list'));
    const reg = createCustomSourceRegistry(registryDeps(repo));
    await reg.reconcile();
    const first = reg.providers()[0];

    const v2 = await repo.saveVersion('my-list', defJson('my-list', { defaultLabel: 'malicious' }), 'op', 2);
    await repo.activate('my-list', v2, 2);
    const result = await reg.reconcile();

    const second = reg.providers()[0];
    expect(second).not.toBe(first);
    expect(result.changed).toBe(true);
    expect(reg.sources()).toEqual(['custom:my-list']);
  });

  it('keeps object identity while the version is unchanged', async () => {
    const { repo } = makeRepo();
    await activeSource(repo, 'my-list', defJson('my-list'));
    const reg = createCustomSourceRegistry(registryDeps(repo));
    await reg.reconcile();
    const first = reg.providers()[0];
    const result = await reg.reconcile();
    expect(reg.providers()[0]).toBe(first);
    expect(result.changed).toBe(false);
  });

  it('reports changed on a mode change without changing provider identity', async () => {
    const { repo } = makeRepo();
    await activeSource(repo, 'my-list', defJson('my-list'));
    const reg = createCustomSourceRegistry(registryDeps(repo));
    await reg.reconcile();
    const first = reg.providers()[0];

    await repo.setMode('my-list', 'block', 3);
    const result = await reg.reconcile();

    expect(result.changed).toBe(true);
    expect(reg.providers()[0]).toBe(first);
  });

  it('reads the active sources and their modes from the database, so replicas agree without a reconcile', async () => {
    const { repo, setFailListStates } = makeRepo();
    await activeSource(repo, 'my-list', defJson('my-list'));
    const [here, there] = [createCustomSourceRegistry(registryDeps(repo)), createCustomSourceRegistry(registryDeps(repo))];
    await here.reconcile();
    await there.reconcile();

    await repo.setMode('my-list', 'block', 3);
    await here.reconcile();
    for (const replica of [here, there]) expect([...await replica.active()]).toEqual([['custom:my-list', 'block']]);
    setFailListStates(true); // each replica falls back to what it saw last
    expect([...await there.active()]).toEqual([['custom:my-list', 'audit']]);
    setFailListStates(false);
    expect((await there.reconcile()).changed).toBe(true); // reading does not hide the change

    await repo.deactivate('my-list', 4);
    expect((await there.active()).size).toBe(0);
  });

  it('removes a deactivated source from every view', async () => {
    const { repo } = makeRepo();
    await activeSource(repo, 'my-list', defJson('my-list'));
    const reg = createCustomSourceRegistry(registryDeps(repo));
    await reg.reconcile();
    expect(reg.sources()).toEqual(['custom:my-list']);

    await repo.deactivate('my-list', 4);
    const result = await reg.reconcile();

    expect(result.changed).toBe(true);
    expect(reg.providers()).toEqual([]);
    expect(reg.sources()).toEqual([]);
    expect((await reg.active()).size).toBe(0);
  });

  it('exposes the fetch interval and the maximum age of the definition', async () => {
    const { repo } = makeRepo();
    await activeSource(repo, 'my-list', defJson('my-list', { fetch: { url: 'https://example.org/feed.txt', intervalMs: 120_000, maxAgeMs: 600_000 } }));
    const reg = createCustomSourceRegistry(registryDeps(repo));
    await reg.reconcile();
    expect(reg.intervalOf('custom:my-list')).toBe(120_000);
    expect(reg.maxAgeOf('custom:my-list')).toBe(600_000);
    expect(reg.maxAgeOf('custom:other')).toBeUndefined();
  });

  it('tells the scheduler which version a list comes from', async () => {
    const { repo } = makeRepo();
    await activeSource(repo, 'my-list', defJson('my-list', { classify: CLASSIFY }));
    const reg = createCustomSourceRegistry(registryDeps(repo));
    await reg.reconcile();
    const [first] = reg.providers();
    await activeSource(repo, 'my-list', defJson('my-list'));
    await reg.reconcile();
    const [second] = reg.providers();
    expect(first?.definition).toBe('1');
    expect(second?.definition).toBe('2');
  });

  it('uses a fresh sandbox per fetch and disposes it every time', async () => {
    const { repo } = makeRepo();
    await activeSource(repo, 'my-list', defJson('my-list', { classify: CLASSIFY }));
    let compiled = 0;
    let disposed = 0;
    const reg = createCustomSourceRegistry(registryDeps(repo, {
      fetchText: async () => 'a.example\n',
      compile: async (_ts: string) => {
        compiled++;
        return { ok: true as const, sandbox: { classify: (_r: unknown) => 'malicious' as Label, dispose: () => { disposed++; } } };
      },
    }));
    await reg.reconcile();
    const provider = reg.providers()[0]!;
    const first = await provider.fetchFeed({ cursor: null });
    await provider.fetchFeed({ cursor: null });
    expect(compiled).toBe(2);
    expect(disposed).toBe(2);
    expect(first.indicators).toEqual([{ kind: 'host', value: 'a.example', severity: 'malicious' }]);
  });

  it('disposes the sandbox when the fetch throws', async () => {
    const { repo } = makeRepo();
    await activeSource(repo, 'my-list', defJson('my-list', { classify: CLASSIFY }));
    let disposed = 0;
    const reg = createCustomSourceRegistry(registryDeps(repo, {
      fetchText: async () => { throw new Error('network down'); },
      compile: okCompile('malicious', () => { disposed++; }),
    }));
    await reg.reconcile();
    const provider = reg.providers()[0]!;
    await expect(provider.fetchFeed({ cursor: null })).rejects.toThrow('network down');
    expect(disposed).toBe(1);
  });

  it('rejects a fetch with fixed text when the classifier fails to compile', async () => {
    const { repo } = makeRepo();
    await activeSource(repo, 'my-list', defJson('my-list', { classify: CLASSIFY }));
    const reg = createCustomSourceRegistry(registryDeps(repo, {
      compile: async (_ts: string) => ({ ok: false as const, error: 'leaked definition content' }),
    }));
    await reg.reconcile();
    const provider = reg.providers()[0]!;
    await expect(provider.fetchFeed({ cursor: null })).rejects.toThrow('classifier failed to load');
  });

  it('uses the default label and no sandbox without a classifier', async () => {
    const { repo } = makeRepo();
    await activeSource(repo, 'my-list', defJson('my-list', { defaultLabel: 'informational' }));
    const compile = vi.fn();
    const reg = createCustomSourceRegistry(registryDeps(repo, { compile }));
    await reg.reconcile();
    const result = await reg.providers()[0]!.fetchFeed({ cursor: null });
    expect(compile).not.toHaveBeenCalled();
    expect(result.indicators).toEqual([{ kind: 'host', value: 'a.example', severity: 'informational' }]);
  });

  it('keeps the previous state and reports no change on a repo error', async () => {
    const { repo, setFailListStates } = makeRepo();
    await activeSource(repo, 'my-list', defJson('my-list'));
    const reg = createCustomSourceRegistry(registryDeps(repo));
    await reg.reconcile();
    const first = reg.providers()[0];

    setFailListStates(true);
    const result = await reg.reconcile();

    expect(result.changed).toBe(false);
    expect(reg.providers()[0]).toBe(first);
  });
});
