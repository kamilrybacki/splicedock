import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import { sqliteDb } from '../helpers/sqlite.js';
import { migrateSqlite } from '../../src/services/database/adapters/sqlite/schema/index.js';
import { createDockwatchStore } from '../../src/services/database/adapters/dockwatch-store.js';
import type { DockwatchRepository } from '../../src/contracts/outbound/dockwatch.js';
import { createOsvProvider } from '../../src/services/dockwatch/adapters/osv/provider.js';
import { runFeed } from '../../src/services/dockwatch/scheduler.js';
import { redactSecrets } from '../../src/services/dockwatch/redact.js';

type Routes = Record<string, { status?: number; body?: string; headers?: Record<string, string> }>;

describe('dockwatch feed (osv over local http)', () => {
  let raw: Database.Database;
  let repo: DockwatchRepository;
  let server: http.Server;
  let base: string;
  let routes: Routes;
  let clock = 1000;
  const rec = (id: string, name: string, versions: string[], withdrawn?: string) =>
    JSON.stringify({ id, withdrawn, affected: [{ package: { ecosystem: 'npm', name }, versions }] });
  const provider = (over = {}) => createOsvProvider({ baseUrl: base, ecosystem: 'npm', fetchFn: (u, i) => fetch(u, i), ...over });
  const run = (id: string, over = {}) =>
    runFeed({ repo, provider: provider(), holder: 'h', now: () => clock++, leaseTtlMs: 10_000, runId: id, ...over });

  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createDockwatchStore(db);
    routes = {};
    server = http.createServer((req, res) => {
      const r = routes[req.url ?? ''];
      res.writeHead(r?.status ?? (r ? 200 : 404), r?.headers ?? {});
      res.end(r?.body ?? '');
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise((ok) => server.close(ok));
    raw.close();
  });

  it('initial sync publishes package and version indicators', async () => {
    routes['/npm/modified_id.csv'] = { body: '2026-01-02T00:00:00Z,MAL-2\n2026-01-01T00:00:00Z,GHSA-x\n' };
    routes['/npm/MAL-2.json'] = { body: rec('MAL-2', 'evil', ['1.0.0']) };
    const out = await run('r1');
    expect(out).toEqual({ status: 'published', revision: 1 });
    const ind = await repo.listIndicators('osv:npm', 1);
    expect(ind.map((i) => i.value).sort()).toEqual(['npm:evil', 'npm:evil@1.0.0']);
  });

  it('delta run merges, and a withdrawn advisory retracts its indicators', async () => {
    routes['/npm/modified_id.csv'] = { body: '2026-01-02T00:00:00Z,MAL-2\n2026-01-01T00:00:00Z,MAL-1\n' };
    routes['/npm/MAL-1.json'] = { body: rec('MAL-1', 'a', ['1']) };
    routes['/npm/MAL-2.json'] = { body: rec('MAL-2', 'b', ['1']) };
    await run('r1');
    routes['/npm/modified_id.csv'] = { body: '2026-02-01T00:00:00Z,MAL-1\n2026-01-02T00:00:00Z,MAL-2\n' };
    routes['/npm/MAL-1.json'] = { body: rec('MAL-1', 'a', ['1'], '2026-02-01T00:00:00Z') };
    expect(await run('r2')).toEqual({ status: 'published', revision: 2 });
    const vals = (await repo.listIndicators('osv:npm', 2)).map((i) => i.value);
    expect(vals).toContain('npm:b');
    expect(vals).not.toContain('npm:a');
    expect((await repo.listAssertions('osv:npm', 2)).find((a) => a.advisoryId === 'MAL-1')?.withdrawn).toBe(true);
  });

  it('keeps package indicators while another active advisory still asserts it', async () => {
    routes['/npm/modified_id.csv'] = { body: '2026-01-03T00:00:00Z,MAL-3\n2026-01-02T00:00:00Z,MAL-2\n2026-01-01T00:00:00Z,MAL-1\n' };
    routes['/npm/MAL-1.json'] = { body: rec('MAL-1', 'a', ['1']) };
    routes['/npm/MAL-2.json'] = { body: rec('MAL-2', 'b', ['1']) };
    routes['/npm/MAL-3.json'] = { body: rec('MAL-3', 'a', ['2']) };
    await run('r1');
    routes['/npm/modified_id.csv'] = { body: '2026-02-01T00:00:00Z,MAL-1\n2026-01-03T00:00:00Z,MAL-3\n2026-01-02T00:00:00Z,MAL-2\n' };
    routes['/npm/MAL-1.json'] = { body: rec('MAL-1', 'a', ['1'], '2026-02-01T00:00:00Z') };
    expect(await run('r2')).toEqual({ status: 'published', revision: 2 });
    const vals = (await repo.listIndicators('osv:npm', 2)).map((i) => i.value);
    expect(vals).toContain('npm:a');
    expect(vals).toContain('npm:a@2');
    // Assertions carry no version, so a still-asserted package keeps all its indicators until the next full refresh (fail-safe over-retention).
    expect(vals).toContain('npm:a@1');
  });

  it('aborts and keeps the current snapshot when too many indicators vanish', async () => {
    routes['/npm/modified_id.csv'] = { body: '2026-01-01T00:00:00Z,MAL-1\n' };
    routes['/npm/MAL-1.json'] = { body: rec('MAL-1', 'a', ['1', '2', '3']) };
    await run('r1');
    routes['/npm/modified_id.csv'] = { body: '2026-02-01T00:00:00Z,MAL-1\n' };
    routes['/npm/MAL-1.json'] = { body: rec('MAL-1', 'a', []) };
    const out = await run('r2');
    expect(out.status).toBe('aborted');
    expect((await repo.currentSnapshot('osv:npm'))?.revision).toBe(1);
  });

  it('reports rate limiting with Retry-After and publishes nothing', async () => {
    routes['/npm/modified_id.csv'] = { status: 429, headers: { 'retry-after': '7' } };
    expect(await run('r1')).toEqual({ status: 'rate-limited', retryAfterMs: 7000 });
    expect(await repo.currentSnapshot('osv:npm')).toBeNull();
  });

  it('enforces response size caps', async () => {
    routes['/npm/modified_id.csv'] = { body: 'x'.repeat(100) };
    const out = await runFeed({ repo, provider: provider({ maxIndexBytes: 10 }), holder: 'h', now: () => clock++, leaseTtlMs: 1000, runId: 'r1' });
    expect(out.status).toBe('failed');
  });

  it('skips when another holder owns the lease', async () => {
    await repo.acquireLease('osv:npm', 'other', 10_000, clock);
    expect(await run('r1')).toEqual({ status: 'skipped', reason: 'lease-held' });
  });

  it('never leaks a feed credential into thrown text, run rows or the stored url', async () => {
    const secret = 'sk-feed-SECRET-123';
    const failing = createOsvProvider({
      baseUrl: base, ecosystem: 'npm',
      fetchFn: async (u) => { throw new Error(`fetch ${u}?Auth-Key=${secret} failed`); },
    });
    const out = await runFeed({ repo, provider: failing, holder: 'h', now: () => clock++, leaseTtlMs: 1000, runId: 'r1', secrets: [secret] });
    expect(out.status).toBe('failed');
    expect(JSON.stringify(out)).not.toContain(secret);
    const dump = JSON.stringify(raw.prepare('SELECT * FROM dockwatch_feed_runs').all());
    expect(dump).not.toContain(secret);
  });

  it('redactSecrets handles encoded and short values', () => {
    expect(redactSecrets('a=k%2Fey b=k/ey', ['k/ey'])).toBe('a=[REDACTED] b=[REDACTED]');
    expect(redactSecrets('abc', ['a'])).toBe('abc');
  });
});
