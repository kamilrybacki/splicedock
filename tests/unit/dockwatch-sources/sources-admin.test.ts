import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCustomSourcesPort } from '../../../src/dockwatch-sources-admin.js';
import { createDockwatchSourcesStore } from '../../../src/services/database/adapters/dockwatch-sources-store.js';
import { migrateDockwatchSources } from '../../../src/services/database/adapters/sqlite/schema/dockwatch-sources.js';
import { parseSourceDefinition } from '../../../src/services/dockwatch-sources/definition.js';
import { FeedNotConfiguredError, RateLimitedError } from '../../../src/contracts/outbound/dockwatch/provider.js';
import { sqliteDb } from '../../helpers/sqlite.js';

const definition = {
  apiVersion: 'dockwatch.splicedock/v1',
  id: 'my-feed',
  title: 'My feed',
  fetch: { url: 'https://example.org/feed.txt', intervalMs: 60_000, maxAgeMs: 120_000 },
  parser: { type: 'text' },
  mapping: { kind: 'host', value: '$' },
};
const classified = { ...definition, classify: { language: 'ts', source: 'function classify(row) {}' } };

describe('custom Dockwatch sources admin port', () => {
  let raw: Database.Database;
  let repo: ReturnType<typeof createDockwatchSourcesStore>;
  const makePort = (overrides: Partial<Parameters<typeof createCustomSourcesPort>[0]> = {}) => {
    const onChanged = vi.fn(async () => {});
    const port = createCustomSourcesPort({
      repo, onChanged, maxAgeMs: 180_000, polling: true, now: () => 100,
      fetchText: async () => 'first.example\nsecond.example\nfirst.example\n',
      compile: async () => ({ ok: false, error: 'fake classifier failure' }),
      ...overrides,
    });
    return { port, onChanged };
  };

  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateDockwatchSources(db);
    repo = createDockwatchSourcesStore(db);
  });
  afterEach(() => { raw.close(); });

  describe('with the built-in source', () => {
    it('offers it before it was ever used, with its definition', async () => {
      const { port } = makePort();
      expect(await port.list()).toEqual([{
        id: 'miswires', name: 'Miswires', activeVersion: null, latestVersion: 0, mode: 'audit', updatedAt: 0,
        featured: { about: expect.any(String), note: expect.stringContaining('author of Splicedock'), homepage: 'https://miswires.fyi' },
      }]);
      expect(await port.get('miswires')).toMatchObject({ definitionVersion: 0, versions: [], definition: { id: 'miswires' } });
      expect(await port.get('miswires', 1)).toBeUndefined();
      expect(await port.get('other')).toBeUndefined();
    });

    it('switches it on and off, and keeps its mode', async () => {
      const { port, onChanged } = makePort();
      expect(await port.setFeatured('miswires', true, 'alice')).toBe(true);
      expect(await port.setMode('miswires', 'block', 'alice')).toBe(true);
      expect(await port.setFeatured('miswires', false, 'alice')).toBe(true);
      expect(await repo.getState('miswires')).toMatchObject({ activeVersion: null, mode: 'block' });
      expect(await port.setFeatured('miswires', true, 'alice')).toBe(true);
      expect(await repo.getState('miswires')).toMatchObject({ activeVersion: 1, mode: 'block' });
      expect(onChanged).toHaveBeenCalledTimes(4);
      expect((await port.list()).map(({ id, activeVersion }) => [id, activeVersion])).toEqual([['miswires', 1]]);
      expect(await port.setFeatured('my-feed', true, 'alice')).toBe(false);
      expect(onChanged).toHaveBeenCalledTimes(4);
    });

    it('keeps its id for the definition of the release', async () => {
      const { port, onChanged } = makePort();
      expect(await port.save({ ...definition, id: 'miswires' }, 'agent:x')).toEqual({ ok: false, errors: ['id: miswires is built in. Save your own version under another id.'] });
      expect(await repo.listStates()).toEqual([]);
      expect(onChanged).not.toHaveBeenCalled();
    });

    it('names what the skills mention that is on this list', async () => {
      const finding = (ruleId: string, severity: 'high' | 'medium', excerpt: string) => ({ ruleId, severity, file: 'SKILL.md', line: 1, excerpt });
      const found = new Map([
        ['team/first', [finding('listed:miswires', 'medium', 'npm:evil-mcp')]],
        ['team/helper', [finding('listed:miswires', 'high', 'npm:evil-mcp@1.0.2'), finding('listed:other', 'high', 'x')]],
      ]);
      const mentions = async (answer: typeof found | undefined) => (await makePort({ mentions: () => answer }).port.list())[0]?.featured?.mentions;
      expect(await mentions(found)).toEqual([
        { skill: 'team/helper', value: 'npm:evil-mcp@1.0.2', label: 'malicious' }, { skill: 'team/first', value: 'npm:evil-mcp', label: 'suspicious' },
      ]);
      expect(await mentions(new Map())).toEqual([]);
      expect(await mentions(undefined)).toBeNull(); // not compared yet
    });
  });

  it('refuses invalid definitions with field errors and leaves storage untouched', async () => {
    const { port, onChanged } = makePort();
    const result = await port.save({ ...definition, fetch: { url: 'http://fake-value.example' } }, 'alice');
    expect(result).toEqual({ ok: false, errors: [expect.stringMatching(/^fetch\.url:/)] });
    expect(JSON.stringify(result)).not.toContain('fake-value.example');
    expect(await repo.listStates()).toEqual([]);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('refuses code that cannot be loaded, and frees the sandbox of code that can', async () => {
    const dispose = vi.fn();
    const { port, onChanged } = makePort({
      compile: async source => source.includes('broken') ? { ok: false, error: 'syntax error' } : { ok: true, sandbox: { classify: () => 'suspicious', dispose } },
      compileProcessor: async () => ({ ok: false, error: 'process function missing' }),
    });
    const broken = { ...definition, classify: { language: 'ts', source: 'function classify(row) { broken' } };
    expect(await port.save(broken, 'alice')).toEqual({ ok: false, errors: ['classify.source: syntax error'] });
    const processed = { ...definition, mapping: undefined, process: { language: 'ts', source: 'function other() {}' } };
    expect(await port.save(JSON.parse(JSON.stringify(processed)), 'alice'))
      .toEqual({ ok: false, errors: ['process.source: process function missing'] });
    expect(await repo.listStates()).toEqual([]);
    expect(onChanged).not.toHaveBeenCalled();
    expect(await port.save(classified, 'alice')).toMatchObject({ ok: true });
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('saves inactive drafts and reconciles each successful change exactly once', async () => {
    const { port, onChanged } = makePort();
    expect(await port.save(definition, 'alice')).toEqual({ ok: true, id: 'my-feed', version: 1 });
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(await repo.getState('my-feed')).toMatchObject({ activeVersion: null, mode: 'audit' });
    expect(await port.activate('my-feed', 9, 'alice')).toBe(false);
    expect(await port.setMode('missing', 'review', 'alice')).toBe(false);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(await port.activate('my-feed', 1, 'alice')).toBe(true);
    expect(onChanged).toHaveBeenCalledTimes(2);
    expect(await port.get('my-feed')).toMatchObject({ activeVersion: 1, mode: 'audit' });
    expect(await port.setMode('my-feed', 'review', 'bob')).toBe(true);
    expect(onChanged).toHaveBeenCalledTimes(3);
    await port.deactivate('my-feed', 'bob');
    expect(onChanged).toHaveBeenCalledTimes(4);
    expect(await port.get('my-feed')).toMatchObject({ activeVersion: null, latestVersion: 1, mode: 'review' });
    expect(await port.activate('my-feed', 1, 'bob')).toBe(true);
    expect(onChanged).toHaveBeenCalledTimes(5);
    expect(await port.get('my-feed')).toMatchObject({ activeVersion: 1, mode: 'review' });
  });

  it('lists summaries and reads the active definition and version authors', async () => {
    let now = 100;
    const { port } = makePort({ now: () => now });
    await port.save(definition, 'alice');
    await port.activate('my-feed', 1, 'alice');
    now = 200;
    await port.save({ ...definition, title: 'New draft' }, 'bob');
    const [summary] = await port.list();
    expect(summary).toEqual({
      id: 'my-feed', name: 'New draft', activeVersion: 1, latestVersion: 2, mode: 'audit', updatedAt: 100,
      snapshot: { fetchedAt: null, indicators: 0, stale: true },
    });
    expect(await port.get('my-feed')).toEqual({
      ...summary, definition: expect.objectContaining({ title: 'My feed' }), definitionVersion: 1,
      versions: [{ version: 2, author: 'bob', createdAt: 200 }, { version: 1, author: 'alice', createdAt: 100 }],
    });
    expect(await port.get('my-feed', 2)).toMatchObject({ activeVersion: 1, definitionVersion: 2, definition: { title: 'New draft' } });
    expect(await port.get('my-feed', 3)).toBeUndefined();
    await port.deactivate('my-feed', 'bob');
    expect(await port.get('my-feed')).toMatchObject({ definitionVersion: 2, definition: { title: 'New draft' } });
    expect(await port.get('missing')).toBeUndefined();
  });

  it('counts indicators and uses the definition age limit with the injected clock', async () => {
    let now = 121_000;
    const currentSnapshot = vi.fn(async () => ({ source: 'custom:my-feed', revision: 3, runId: 'run', publishedAt: 1_000 }));
    const listIndicators = vi.fn(async () => [{ kind: 'host', value: 'sample.example', severity: 'suspicious' }]);
    const { port } = makePort({ now: () => now, dockwatch: { currentSnapshot, listIndicators } });
    await port.save(definition, 'alice');
    expect((await port.list())[0]?.snapshot).toEqual({ fetchedAt: 1_000, indicators: 1, stale: false });
    expect(currentSnapshot).toHaveBeenCalledWith('custom:my-feed');
    expect(listIndicators).toHaveBeenCalledWith('custom:my-feed', 3);
    now += 1;
    expect((await port.get('my-feed'))?.snapshot?.stale).toBe(true);
  });

  it('uses the id if stored JSON cannot be parsed', async () => {
    const { port } = makePort();
    await repo.saveVersion('old-feed', '{invalid', 'alice', 100);
    expect((await port.list())[0]).toMatchObject({ id: 'old-feed', name: 'old-feed' });
    expect(await port.get('old-feed')).toMatchObject({ definition: null });
  });

  it('tests through the real provider and returns a capped sample of kinds and labels', async () => {
    const fetchText = vi.fn(async () => Array.from({ length: 12 }, (_, i) => `host-${i}.example`).join('\n'));
    const dispose = vi.fn();
    const compile = vi.fn(async () => ({
      ok: true as const, sandbox: { classify: () => 'malicious' as const, dispose },
    }));
    const { port, onChanged } = makePort({ fetchText, compile });
    expect(await port.test(classified)).toEqual({
      ok: true, indicators: 12, labels: { malicious: 12 },
      sample: Array.from({ length: 10 }, () => ({ kind: 'host', label: 'malicious' })),
    });
    expect(compile).toHaveBeenCalledExactlyOnceWith(classified.classify.source);
    expect(fetchText).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
    expect(await repo.listStates()).toEqual([]);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('returns a fixed error on fetch failure and still disposes the sandbox', async () => {
    const dispose = vi.fn();
    const { port } = makePort({
      fetchText: async () => { throw new Error('https://fake-error.example fake-secret-name'); },
      compile: async () => ({ ok: true, sandbox: { classify: () => 'suspicious', dispose } }),
    });
    expect(await port.test(classified)).toEqual({ ok: false, error: 'Source test failed' });
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('rejects invalid previews before fetch and keeps compile failures private', async () => {
    const fetchText = vi.fn();
    const { port } = makePort({ fetchText });
    expect(await port.test({})).toEqual({ ok: false, error: 'Invalid source definition', details: expect.arrayContaining(['apiVersion: invalid value']) });
    expect(await port.test(classified)).toEqual({ ok: false, error: 'Source test failed', reason: 'Classifier failed to load' });
    expect(fetchText).not.toHaveBeenCalled();
  });

  it.each<[string, Error | string, string | undefined]>([
    ['the status of the server', new Error('http 404'), 'http 404'],
    ['an address that is not allowed', Object.assign(new Error('blocked address'), { code: 'EBLOCKED' }), 'blocked address'],
    ['a name that does not exist', Object.assign(new Error('getaddrinfo ENOTFOUND lists.example'), { code: 'ENOTFOUND' }), 'no connection (ENOTFOUND)'],
    ['a key that is not set', new FeedNotConfiguredError('no-auth-key'), 'the key that fetch.secretRef names is not set'],
    ['a server that asks to wait', new RateLimitedError(60_000), 'the server asks to wait (HTTP 429 or 503)'],
    ['an answer that is not JSON', '<html>private text</html>', 'the answer is not valid JSON'],
    ['nothing it does not know', new Error('private text'), undefined],
  ])('tells the person in the admin UI why a test failed: %s', async (_name, answer, reason) => {
    const { port } = makePort({ fetchText: async () => { if (answer instanceof Error) throw answer; return answer; } });
    const result = await port.test({ ...port.template() as object, parser: { type: 'json', path: '$' } });
    expect(result).toEqual({ ok: false, error: 'Source test failed', ...(reason ? { reason } : {}) });
  });

  it('provides a valid template that maps a text feed', async () => {
    const { port } = makePort();
    expect(parseSourceDefinition(port.template()).ok).toBe(true);
    expect(await port.test(port.template())).toEqual({
      ok: true, indicators: 2, labels: { suspicious: 2 },
      sample: [{ kind: 'host', label: 'suspicious' }, { kind: 'host', label: 'suspicious' }],
    });
  });
});
