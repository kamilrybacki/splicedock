// Two replicas on one Postgres. The gateway under test is the real entrypoint; its sibling is a
// second connection that changes the shared tables and speaks on the invalidation bus.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TransportInvalidationBus,
  createPgTransport,
  type InvalidationMessage,
} from '../../src/services/database/adapters/invalidation/bus.js';
import { createRuntimeSettingsStore } from '../../src/services/database/adapters/runtime-settings-store.js';
import { SplicedockStore } from '../../src/services/database/adapters/store.js';
import { MCP_GUARD_BLOCKING } from '../../src/services/runtime-settings/index.js';
import { PG_SKIP_REASON, TEST_PG_DSN, createIsolatedSchema, type IsolatedSchema } from '../helpers/pg-test.js';
import { ADMIN_TOKEN, bootMain, waitReady, type Booted } from './main-boot-harness.js';
import { createStubUpstream, type StubUpstream } from './stub-upstream.js';

describe.skipIf(!TEST_PG_DSN)(TEST_PG_DSN ? 'MCP Guard on two replicas' : `MCP Guard on two replicas [skipped: ${PG_SKIP_REASON}]`, () => {
  let schema: IsolatedSchema;
  let upstream: StubUpstream;
  let gateway: Booted;
  let store: SplicedockStore;
  let sibling: TransportInvalidationBus;
  let heard: InvalidationMessage[];

  beforeEach(async () => {
    schema = await createIsolatedSchema(TEST_PG_DSN!);
    upstream = await createStubUpstream([{ name: 'echo', description: 'Echo', response: 'hi' }]);
    gateway = await bootMain({
      config: {
        profiles: { default: { tools: ['*'] } },
        tools: [{ type: 'mcp_proxy', name: 'up', service_dns: upstream.host, port: upstream.port, transport: 'streamable_http' }],
        mcp_guard: { enabled: true },
      },
      env: { SPLICEDOCK_DB_DSN: schema.dsn },
    });
    await waitReady(gateway);
    store = await SplicedockStore.open(schema.dsn);
    sibling = new TransportInvalidationBus({
      transport: createPgTransport(schema.dsn, (channel, payload) => store.notify(channel, payload)),
      replicaId: `sibling-${Date.now()}`,
      log: { info: () => {}, warn: () => {} },
    });
    heard = [];
    sibling.onMessage((message) => { heard.push(message); });
    await sibling.start();
  });

  afterEach(async () => {
    await sibling.stop();
    await store.close();
    await gateway.shutdown();
    await gateway.cleanup();
    await upstream.teardown();
    await schema.drop();
  });

  const api = async (method: string, path: string, body?: unknown): Promise<{ data: Array<Record<string, unknown>> }> => {
    const res = await fetch(`${gateway.adminUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(res.ok, `${method} ${path}: ${res.status}`).toBe(true);
    return await res.json() as { data: Array<Record<string, unknown>> };
  };
  const tools = async (): Promise<unknown[]> => (await api('GET', '/api/v1/tools')).data.map((tool) => tool['id']);
  const offersEcho = () => vi.waitFor(async () => { expect(await tools()).toContain('up__echo'); }, { timeout: 5_000, interval: 50 });
  const heardGuardChange = () => vi.waitFor(() => { expect(heard.map((message) => message.kind)).toContain('mcp-guard'); }, { timeout: 5_000 });

  it('checks its servers at once when another replica changed a switch', async () => {
    expect(await tools()).not.toContain('up__echo');
    await createRuntimeSettingsStore(store.consentDatabase()).set(MCP_GUARD_BLOCKING, 'off', 'sibling', Date.now());
    await sibling.publish('mcp-guard');
    await offersEcho();
  });

  it('tells the other replicas about a switch that it changed', async () => {
    const login = await fetch(`${gateway.adminUrl}/admin/login`, {
      method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: ADMIN_TOKEN }),
    });
    const cookie = (login.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';
    const res = await fetch(`${gateway.adminUrl}/admin/config/features/${MCP_GUARD_BLOCKING}`, {
      method: 'POST', headers: { cookie, 'x-splicedock-csrf': '1', 'content-type': 'application/json' }, body: '{"enabled":false}',
    });
    expect(res.status).toBe(200);
    await heardGuardChange();
    await offersEcho();
  });

  it('tells the other replicas about a decision', async () => {
    const pending = (await api('GET', '/api/v1/approvals')).data.filter((approval) => approval['status'] === 'pending');
    expect(pending).toHaveLength(1);
    await api('POST', `/api/v1/approvals/${String(pending[0]!['id'])}/approve`, {});
    await heardGuardChange();
    await offersEcho();
  });
});
