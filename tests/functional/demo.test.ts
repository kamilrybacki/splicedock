import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from 'js-yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { splicedockConfigSchema } from '../../src/config/schema.js';
import { reachable, runDemo } from '../../src/demo.js';
import { demoConfig } from '../../src/demo-config.js';
import { startDemoDatabase } from '../../src/demo-database.js';

const GATEWAY = [process.execPath, '--import', 'tsx', 'src/main.ts'];
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean(); });

interface Demo {
  readonly output: () => string;
  readonly saw: (text: string) => Promise<void>;
  readonly decide: (action: 'approve' | 'reject') => Promise<number>;
  readonly stop: () => Promise<number>;
  readonly files: () => string[];
}

function startDemo(extra: { env?: Record<string, string>; gateway?: string[] } = {}): Demo {
  const dir = mkdtempSync(join(tmpdir(), 'demo-test-'));
  vi.stubEnv('TMPDIR', dir);
  const lines: string[] = [];
  const stopped = new AbortController();
  const result = runDemo({
    env: { ...process.env, ...extra.env }, say: line => { lines.push(line); }, signal: stopped.signal, gateway: extra.gateway ?? GATEWAY,
  });
  const output = (): string => lines.join('\n');
  const stop = async (): Promise<number> => { stopped.abort(); return await result; };
  cleanups.push(async () => { await stop(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });
  return {
    output, stop,
    files: () => readdirSync(dir).filter(name => name.startsWith('splicedock-demo-')),
    saw: async text => { await vi.waitFor(() => { expect(output()).toContain(text); }, { timeout: 60_000, interval: 100 }); },
    decide: async action => {
      const admin = /Admin UI\s+(\S+)\/admin\//.exec(output())?.[1] ?? '';
      const headers = { Authorization: `Bearer ${/Token\s+(\S+)/.exec(output())?.[1]}`, 'Content-Type': 'application/json' };
      const listed = await (await fetch(`${admin}/api/v1/approvals?status=pending`, { headers })).json() as { data: { id: string }[] };
      return (await fetch(`${admin}/api/v1/approvals/${listed.data[0]?.id}/${action}`, { method: 'POST', headers, body: '{}' })).status;
    },
  };
}

describe('splicedock demo', () => {
  it('runs one call, denies one, and lets a person decide about the third', async () => {
    const demo = startDemo({ env: { SPLICEDOCK_DB_DSN: 'postgres://must-not-be-used.invalid/db' } });
    await demo.saw('waits for you');
    expect(demo.output()).toContain('sessions: 48,211 rows');
    expect(demo.output()).toContain('denied by the policy');
    expect(await demo.decide('approve')).toBe(200);
    await demo.saw('approved by you\n      deleted 48,211 rows from sessions');
    await demo.saw('claude mcp add --transport http splicedock-demo');
    expect(demo.files()).toHaveLength(1);
    expect(await demo.stop()).toBe(0);
    expect(demo.files()).toEqual([]);
  }, 90_000);

  it('deletes nothing after a rejection, and uses another port when its own is taken', async () => {
    const taken = createServer();
    await new Promise<void>(resolve => { taken.once('error', () => { resolve(); }).listen(8788, '127.0.0.1', resolve); });
    cleanups.push(() => { taken.close(); });
    const demo = startDemo();
    await demo.saw('waits for you');
    expect(await demo.decide('reject')).toBe(200);
    await demo.saw('rejected by you\n      nothing was deleted');
    await demo.saw('claude mcp add');
    expect(demo.output()).not.toContain(':8788/mcp');
  }, 90_000);

  it('stops at once while a call still waits for a person', async () => {
    const demo = startDemo({ env: { SPLICEDOCK_DEMO_HOST: '0.0.0.0' } });
    await demo.saw('waits for you');
    const started = Date.now();
    expect(await demo.stop()).toBe(0);
    expect(Date.now() - started).toBeLessThan(4000);
    expect(demo.files()).toEqual([]);
  }, 90_000);

  it('connects to the interface that the demo listens on', () => {
    expect(['127.0.0.1', '0.0.0.0', '::', '::1', '192.168.1.5'].map(reachable)).toEqual(['127.0.0.1', '127.0.0.1', '127.0.0.1', '[::1]', '192.168.1.5']);
  });

  it('reports a gateway that does not start, and removes its files', async () => {
    const demo = startDemo({ gateway: [process.execPath, '-e', 'console.log("no luck today"); process.exit(3)'] });
    await demo.saw('no luck today');
    expect(demo.output()).toContain('The demo failed: the gateway stopped while starting');
    expect(await demo.stop()).toBe(1);
    expect(demo.files()).toEqual([]);
  }, 30_000);
});

describe('demo configuration', () => {
  it('stays on the given interface and lets nobody run a program', () => {
    const config = splicedockConfigSchema.parse(load(demoConfig({ host: '127.0.0.1', mcpPort: 1, adminPort: 2, databaseUrl: 'http://127.0.0.1:3' })));
    expect(config.server).toMatchObject({ host: '127.0.0.1', admin_host: '127.0.0.1', cli_whitelist: [], mcp_upstream_allowlist: [], require_profile_token: true });
    expect(config.tools.every(tool => tool.type === 'http')).toBe(true);
  });
});

describe('demo database', () => {
  it('answers what the tools ask and refuses the rest', async () => {
    const database = await startDemoDatabase();
    cleanups.push(() => { database.close(); });
    const post = async (path: string, body: string): Promise<[number, string]> => {
      const response = await fetch(database.url + path, { method: 'POST', body });
      return [response.status, await response.text()];
    };
    expect(await post('/delete-rows', '{"table":"orders"}')).toEqual([200, 'deleted 96,302 rows from orders']);
    expect(await post('/tables', '')).toEqual([200, 'customers: 12,840 rows\norders: 0 rows\nsessions: 48,211 rows']);
    expect((await post('/delete-rows', '{"table":"constructor"}'))[0]).toBe(404);
    expect((await post('/drop-table', '{"table":"orders"}'))[0]).toBe(404);
    expect((await post('/tables', '{'))[0]).toBe(400);
    expect((await post('/tables', 'x'.repeat(5000)))[0]).toBe(400);
  });
});
