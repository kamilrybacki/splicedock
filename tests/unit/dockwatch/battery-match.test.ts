import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createDockwatchStore } from '../../../src/services/database/adapters/dockwatch-store.js';
import type { DockwatchRepository, IndicatorInput } from '../../../src/contracts/outbound/dockwatch.js';
import {
  hostCandidates, indicatorMatchFacts, packageCandidates, subjectFromFacts,
} from '../../../src/services/mcp-guard/indicator-match.js';

describe('hostCandidates: edge cases', () => {
  it('lowercases mixed-case hosts', () => {
    expect(hostCandidates('MCP.EVIL.Example')).toEqual(['mcp.evil.example', 'evil.example']);
  });

  it('strips one or several trailing dots', () => {
    expect(hostCandidates('evil.example.')).toEqual(['evil.example']);
    expect(hostCandidates('evil.example...')).toEqual(['evil.example']);
    expect(hostCandidates('evil.example.:443')).toEqual(['evil.example']);
  });

  it('trims surrounding whitespace', () => {
    expect(hostCandidates('  evil.example  ')).toEqual(['evil.example']);
  });

  it('offers every parent of a deep subdomain but never the bare TLD', () => {
    expect(hostCandidates('a.b.c.evil.example')).toEqual([
      'a.b.c.evil.example', 'b.c.evil.example', 'c.evil.example', 'evil.example',
    ]);
  });

  it('returns nothing for empty, whitespace-only, dot-only and port-only input', () => {
    expect(hostCandidates('')).toEqual([]);
    expect(hostCandidates('   ')).toEqual([]);
    expect(hostCandidates('.')).toEqual([]);
    expect(hostCandidates('...')).toEqual([]);
    expect(hostCandidates(':8080')).toEqual([]);
  });

  it('returns nothing for bracketed IPv6 literals', () => {
    expect(hostCandidates('[::1]')).toEqual([]);
    expect(hostCandidates('[2001:db8::1]:8443')).toEqual([]);
  });

  it('rejects hosts that would change meaning when parsed as a URL authority', () => {
    expect(hostCandidates('evil.example/path')).not.toContain('evil.example/path');
    for (const raw of ['user@evil.example', 'evil.example?x=1', 'evil.example#f', 'a b.example']) {
      for (const c of hostCandidates(raw)) expect(c).toMatch(/^[a-z0-9_.-]+$/);
    }
    expect(hostCandidates('a b.example')).toEqual([]);
  });

  it('keeps underscores and hyphens', () => {
    expect(hostCandidates('my_host.sub-domain.example')).toEqual(['my_host.sub-domain.example', 'sub-domain.example']);
  });

  it('does not strip a port-looking suffix that is not numeric', () => {
    expect(hostCandidates('evil.example:abc')).toEqual([]);
  });

  it('handles a very long label list without throwing', () => {
    const host = `${Array.from({ length: 120 }, (_, i) => `l${i}`).join('.')}.example`;
    const out = hostCandidates(host);
    expect(out[0]).toBe(host);
    expect(out.at(-1)).toBe('l119.example');
    expect(out).toHaveLength(120);
  });
});

describe('packageCandidates: edge cases', () => {
  it('keeps scoped npm names intact', () => {
    expect(packageCandidates({ ecosystem: 'npm', name: '@scope/pkg', version: '2.0.0' })).toEqual(['npm:@scope/pkg@2.0.0', 'npm:@scope/pkg']);
  });

  it('lowercases only the ecosystem, not the package name', () => {
    expect(packageCandidates({ ecosystem: 'PyPI', name: 'Django' })).toEqual(['pypi:Django']);
  });

  it('treats an empty version string as no version', () => {
    expect(packageCandidates({ ecosystem: 'npm', name: 'x', version: '' })).toEqual(['npm:x']);
  });
});

describe('subjectFromFacts: malformed input', () => {
  it('returns an empty subject for missing, null or non-object subjects', () => {
    expect(subjectFromFacts({})).toEqual({ hosts: [], packages: [] });
    expect(subjectFromFacts({ subject: null })).toEqual({ hosts: [], packages: [] });
    expect(subjectFromFacts({ subject: 'evil.example' })).toEqual({ hosts: [], packages: [] });
    expect(subjectFromFacts({ subject: 42 })).toEqual({ hosts: [], packages: [] });
  });

  it('drops non-string hosts and packages missing ecosystem or name', () => {
    const s = subjectFromFacts({
      subject: {
        hosts: ['ok.example', 1, null, { h: 'x' }],
        packages: [{ ecosystem: 'npm', name: 'a' }, { ecosystem: 'npm' }, { name: 'b' }, null, 'npm:c', { ecosystem: 1, name: 'd' }],
      },
    });
    expect(s.hosts).toEqual(['ok.example']);
    expect(s.packages).toEqual([{ ecosystem: 'npm', name: 'a' }]);
  });

  it('ignores hosts/packages that are not arrays', () => {
    expect(subjectFromFacts({ subject: { hosts: 'evil.example', packages: { ecosystem: 'npm', name: 'a' } } }))
      .toEqual({ hosts: [], packages: [] });
  });
});

describe('indicatorMatchFacts against a real store', () => {
  let raw: Database.Database;
  let repo: ReturnType<typeof createDockwatchStore>;
  const T0 = 1_000_000;
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createDockwatchStore(db);
  });
  afterEach(() => raw.close());

  const publish = async (source: string, indicators: readonly IndicatorInput[]): Promise<void> => {
    await repo.acquireLease(source, 'h', 10_000, T0);
    await repo.publishSnapshot({ source, holder: 'h', runId: `r-${source}`, now: T0, assertions: [], indicators }, 10_000);
  };
  const host = (value: string, severity = 'high'): IndicatorInput => ({ kind: 'host', value, severity });
  const pkg = (value: string, severity = 'critical'): IndicatorInput => ({ kind: 'package', value, severity });

  it('matches regardless of host case and a trailing dot', async () => {
    await publish('s', [host('evil.example')]);
    for (const h of ['EVIL.EXAMPLE', 'Evil.Example.', 'evil.example:8443']) {
      const f = await indicatorMatchFacts(repo, ['s'], { hosts: [h], packages: [] });
      expect(f, h).toMatchObject({ complete: true, matches: [{ value: 'evil.example' }] });
    }
  });

  it('matches a subdomain of a listed bad host', async () => {
    await publish('s', [host('evil.example')]);
    const f = await indicatorMatchFacts(repo, ['s'], { hosts: ['a.b.mcp.evil.example'], packages: [] });
    expect(f.matches.map((m) => m.value)).toEqual(['evil.example']);
  });

  it('does not match a parent of a listed bad host, a sibling, or a lookalike suffix', async () => {
    await publish('s', [host('mcp.evil.example')]);
    for (const h of ['evil.example', 'other.evil.example', 'notmcp.evil.example', 'mcp.evil.example.attacker.test']) {
      const f = await indicatorMatchFacts(repo, ['s'], { hosts: [h], packages: [] });
      expect(f, h).toEqual({ complete: true, matches: [] });
    }
  });

  it('does not let a bare TLD indicator match every host under it', async () => {
    await publish('s', [host('example')]);
    const f = await indicatorMatchFacts(repo, ['s'], { hosts: ['anything.example'], packages: [] });
    expect(f.matches).toEqual([]);
  });

  it('an empty subject is complete with no matches and never queries indicators', async () => {
    await publish('s', [host('evil.example')]);
    const spy = vi.spyOn(repo, 'findIndicators');
    expect(await indicatorMatchFacts(repo, ['s'], { hosts: [], packages: [] })).toEqual({ complete: true, matches: [] });
    expect(spy).not.toHaveBeenCalled();
  });

  it('empty or invalid host strings are ignored without breaking valid ones', async () => {
    await publish('s', [host('evil.example')]);
    const f = await indicatorMatchFacts(repo, ['s'], { hosts: ['', '   ', '[::1]', 'bad host', 'evil.example'], packages: [] });
    expect(f.matches).toHaveLength(1);
  });

  it('a subject of only unparseable hosts is complete and clean (documented: no identity -> no match)', async () => {
    await publish('s', [host('evil.example')]);
    expect(await indicatorMatchFacts(repo, ['s'], { hosts: ['', '[::1]'], packages: [] })).toEqual({ complete: true, matches: [] });
  });

  it('matches a versioned package indicator exactly and a name-level indicator for any version', async () => {
    await publish('s', [pkg('npm:axios@1.14.1'), pkg('npm:@scope/evil')]);
    const hit = await indicatorMatchFacts(repo, ['s'], { hosts: [], packages: [{ ecosystem: 'NPM', name: 'axios', version: '1.14.1' }] });
    expect(hit.matches).toEqual([{ source: 's', kind: 'package', value: 'npm:axios@1.14.1', severity: 'critical' }]);
    const other = await indicatorMatchFacts(repo, ['s'], { hosts: [], packages: [{ ecosystem: 'npm', name: 'axios', version: '1.14.0' }] });
    expect(other.matches).toEqual([]);
    const anyVersion = await indicatorMatchFacts(repo, ['s'], { hosts: [], packages: [{ ecosystem: 'npm', name: '@scope/evil', version: '9.9.9' }] });
    expect(anyVersion.matches.map((m) => m.value)).toEqual(['npm:@scope/evil']);
  });

  it('does not cross kinds: a host indicator never matches a package and vice versa', async () => {
    await publish('s', [host('npm:axios'), pkg('evil.example')]);
    const f = await indicatorMatchFacts(repo, ['s'], { hosts: ['evil.example'], packages: [{ ecosystem: 'npm', name: 'axios' }] });
    expect(f).toEqual({ complete: true, matches: [] });
  });

  it('reports hosts and packages together, and one hit per source that lists it', async () => {
    await publish('a', [host('evil.example'), pkg('npm:bad')]);
    await publish('b', [host('evil.example', 'medium')]);
    const f = await indicatorMatchFacts(repo, ['a', 'b'], { hosts: ['x.evil.example'], packages: [{ ecosystem: 'npm', name: 'bad' }] });
    expect(f.complete).toBe(true);
    expect(f.matches.map((m) => `${m.source}/${m.kind}/${m.value}/${m.severity}`).sort()).toEqual([
      'a/host/evil.example/high', 'a/package/npm:bad/critical', 'b/host/evil.example/medium',
    ]);
  });

  it('one source without a snapshot makes the result incomplete even when another matched', async () => {
    await publish('a', [host('evil.example')]);
    const f = await indicatorMatchFacts(repo, ['a', 'never'], { hosts: ['evil.example'], packages: [] });
    expect(f).toEqual({ complete: false, matches: [] });
  });

  it('only consults the current revision: indicators dropped in a newer snapshot no longer match', async () => {
    await publish('s', [host('evil.example'), host('other.example')]);
    await repo.acquireLease('s', 'h', 10_000, T0 + 1);
    await repo.publishSnapshot({ source: 's', holder: 'h', runId: 'r2', now: T0 + 1, assertions: [], indicators: [host('other.example')] }, 10_000);
    const f = await indicatorMatchFacts(repo, ['s'], { hosts: ['evil.example'], packages: [] });
    expect(f).toEqual({ complete: true, matches: [] });
  });

  it('deduplicates repeated subject hosts and packages', async () => {
    await publish('s', [host('evil.example'), pkg('npm:bad')]);
    const f = await indicatorMatchFacts(repo, ['s'], {
      hosts: ['evil.example', 'EVIL.example.', 'evil.example'],
      packages: [{ ecosystem: 'npm', name: 'bad' }, { ecosystem: 'NPM', name: 'bad' }],
    });
    expect(f.matches).toHaveLength(2);
  });
});

describe('indicatorMatchFacts at scale', () => {
  let raw: Database.Database;
  let repo: ReturnType<typeof createDockwatchStore>;
  const T0 = 1_000_000;
  const N = 5_000;
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createDockwatchStore(db);
  });
  afterEach(() => raw.close());

  const seed = async (indicators: readonly IndicatorInput[]): Promise<void> => {
    await repo.acquireLease('s', 'h', 60_000, T0);
    await repo.publishSnapshot({ source: 's', holder: 'h', runId: 'r', now: T0, assertions: [], indicators }, 60_000);
  };

  it('finds one hit among 5000 stored hosts and never a false hit', async () => {
    await seed(Array.from({ length: N }, (_, i) => ({ kind: 'host', value: `bad${i}.example`, severity: 'high' })));
    const hit = await indicatorMatchFacts(repo, ['s'], { hosts: ['deep.bad4999.example'], packages: [] });
    expect(hit).toMatchObject({ complete: true, matches: [{ value: 'bad4999.example' }] });
    const first = await indicatorMatchFacts(repo, ['s'], { hosts: ['BAD0.example.'], packages: [] });
    expect(first.matches.map((m) => m.value)).toEqual(['bad0.example']);
    const miss = await indicatorMatchFacts(repo, ['s'], { hosts: [`bad${N}.example`], packages: [] });
    expect(miss).toEqual({ complete: true, matches: [] });
  });

  it('copes with a subject carrying 5000 hosts (query values are chunked) and finds the one bad one', async () => {
    await seed([{ kind: 'host', value: 'host4321.bad.example', severity: 'critical' }]);
    const hosts = Array.from({ length: N }, (_, i) => `host${i}.bad.example`);
    const f = await indicatorMatchFacts(repo, ['s'], { hosts, packages: [] });
    expect(f.complete).toBe(true);
    expect(f.matches).toEqual([{ source: 's', kind: 'host', value: 'host4321.bad.example', severity: 'critical' }]);
  });

  it('copes with a subject carrying 5000 packages', async () => {
    await seed([{ kind: 'package', value: 'npm:pkg-4242', severity: 'high' }]);
    const packages = Array.from({ length: N }, (_, i) => ({ ecosystem: 'npm', name: `pkg-${i}`, version: '1.0.0' }));
    const f = await indicatorMatchFacts(repo, ['s'], { hosts: [], packages });
    expect(f.complete).toBe(true);
    expect(f.matches.map((m) => m.value)).toEqual(['npm:pkg-4242']);
  });

  it('returns every match when thousands of indicators match at once', async () => {
    await seed(Array.from({ length: N }, (_, i) => ({ kind: 'host', value: `m${i}.example`, severity: 'low' })));
    const hosts = Array.from({ length: N }, (_, i) => `m${i}.example`);
    const f = await indicatorMatchFacts(repo, ['s'], { hosts, packages: [] });
    expect(f.complete).toBe(true);
    expect(f.matches).toHaveLength(N);
  });
});

describe('indicatorMatchFacts: failing repo', () => {
  const ok = { currentSnapshot: async (s: string) => ({ source: s, revision: 1, runId: 'r', publishedAt: 0 }) };
  const subject = { hosts: ['evil.example'], packages: [{ ecosystem: 'npm', name: 'x' }] };

  it('is incomplete when the second source throws after the first matched, and drops the first source matches', async () => {
    const repo: Pick<DockwatchRepository, 'currentSnapshot' | 'findIndicators'> = {
      currentSnapshot: async (s) => {
        if (s === 'b') throw new Error('db');
        return ok.currentSnapshot(s);
      },
      findIndicators: async () => [{ kind: 'host', value: 'evil.example', severity: 'high' }],
    };
    expect(await indicatorMatchFacts(repo, ['a', 'b'], subject)).toEqual({ complete: false, matches: [] });
  });

  it('is incomplete when only the package lookup throws', async () => {
    const repo: Pick<DockwatchRepository, 'currentSnapshot' | 'findIndicators'> = {
      ...ok,
      findIndicators: async (_s, _r, kind) => {
        if (kind === 'package') throw new Error('package index missing');
        return [];
      },
    };
    expect(await indicatorMatchFacts(repo, ['a'], subject)).toEqual({ complete: false, matches: [] });
  });

  it('does not reject when findIndicators throws synchronously', async () => {
    const repo = { ...ok, findIndicators: () => { throw new Error('sync'); } } as unknown as Pick<DockwatchRepository, 'currentSnapshot' | 'findIndicators'>;
    await expect(indicatorMatchFacts(repo, ['a'], subject)).resolves.toEqual({ complete: false, matches: [] });
  });
});
