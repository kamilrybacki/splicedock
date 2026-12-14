import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import { sqliteDb } from '../helpers/sqlite.js';
import { migrateSqlite } from '../../src/services/database/adapters/sqlite/schema/index.js';
import { createDockwatchStore } from '../../src/services/database/adapters/dockwatch-store.js';
import { createMcpGuardStore } from '../../src/services/database/adapters/mcp-guard-store.js';
import type { DockwatchRepository } from '../../src/contracts/outbound/dockwatch.js';
import type { McpGuardRepository } from '../../src/contracts/outbound/mcp-guard.js';
import { createCertPlProvider } from '../../src/services/dockwatch/adapters/certpl/provider.js';
import { runFeed } from '../../src/services/dockwatch/scheduler.js';
import { createAdmissionService } from '../../src/services/mcp-guard/admission.js';
import { buildDefaultPlan } from '../../src/services/mcp-guard/defaults.js';
import { indicatorSnapshotFacts } from '../../src/services/mcp-guard/snapshot-facts.js';
import { indicatorMatchFacts, subjectFromFacts } from '../../src/services/mcp-guard/indicator-match.js';

// Smoke: a CERT.pl-shaped feed served over local HTTP is ingested by the real provider + scheduler,
// then the real admission gate decides for "bad" (listed) and clean MCP servers.
const SOURCES = ['certpl:domains'];
const manifest = { tools: [{ name: 'echo', description: 'echoes' }], prompts: [] };
const entry = (domain: string, del: string | null = null) =>
  ({ RegisterPositionId: 1, DomainAddress: domain, InsertDate: '2026-01-01', DeleteDate: del });

describe('OSINT feed smoke: bad MCP servers are denied by Dockwatch indicators', () => {
  let raw: Database.Database;
  let dw: DockwatchRepository;
  let guard: McpGuardRepository;
  let server: http.Server;
  let feed: unknown[];
  let n = 0;

  const publish = async (runId: string) => {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return runFeed({
      repo: dw, provider: createCertPlProvider({ baseUrl: base, fetchFn: (u, i) => fetch(u, i) }),
      holder: 'smoke', now: () => 1000 + n++, leaseTtlMs: 10_000, runId,
    });
  };
  const admit = (host: string) => createAdmissionService({
    repo: guard, enabled: true, plan: buildDefaultPlan({ requireIndicatorSnapshot: true }),
    now: () => 2000 + n++, newId: () => `a${n++}`,
    extraFacts: async (facts) => ({
      indicatorSnapshot: await indicatorSnapshotFacts(dw, SOURCES, 10_000_000, 2000 + n),
      indicatorMatches: await indicatorMatchFacts(dw, SOURCES, subjectFromFacts(facts)),
    }),
  }).admit({
    subjectKey: `mcp_proxy:${host}`, manifest,
    sections: { identity: { url: `https://${host}/mcp` }, capabilities: {}, execution: {}, policy: {} },
    facts: { manifest, subject: { hosts: [host], packages: [] } } as never,
  });

  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    dw = createDockwatchStore(db);
    guard = createMcpGuardStore(db);
    feed = [entry('evil-mcp.example'), entry('retired.example', '2026-02-01')];
    server = http.createServer((req, res) => {
      res.writeHead(req.url === '/domains/v2/domains.json' ? 200 : 404);
      res.end(JSON.stringify(feed));
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  });
  afterEach(async () => {
    await new Promise((ok) => server.close(ok));
    raw.close();
  });

  it('denies a listed host and a subdomain of it, admits clean and delisted hosts', async () => {
    expect(await publish('r1')).toMatchObject({ status: 'published' });
    const deny = await admit('evil-mcp.example');
    expect(deny.admitted).toBe(false);
    expect(deny.decision?.reasons.join()).toContain('critical');
    expect((await admit('api.evil-mcp.example')).admitted).toBe(false);
    // clean/delisted subjects are not denied for indicator reasons (they await operator review instead)
    for (const host of ['good-mcp.example', 'retired.example']) {
      const r = await admit(host);
      expect(r.decision?.reasons.join() ?? '').not.toContain('critical');
    }
  });

  it('control: an unlisted feed does not block, and fails closed with no snapshot', async () => {
    const before = await admit('evil-mcp.example');
    expect(before.admitted).toBe(false);
    expect(before.decision?.reasons.join()).toContain('required-coverage');
    feed = [entry('other.example')];
    await publish('r1');
    const after = await admit('evil-mcp.example');
    expect(after.decision?.reasons.join() ?? '').not.toContain('critical');
  });
});
