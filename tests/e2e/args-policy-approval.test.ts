// End-to-end coverage of the argument policy on an http tool.
//
// Boots the MCP express app with a real ApprovalService (in-memory SQLite)
// and a real argument guard. The tool posts to a local target server, so the
// test can count how many requests actually left the gateway.

import { unusedBroker } from '../helpers/broker.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { ToolRegistry } from '../../src/services/tools/registry.js';
import { ProfileRegistry } from '../../src/services/profiles/registry.js';
import { ProfileService } from '../../src/services/profiles/base.js';
import { ToolService } from '../../src/services/tools/base.js';
import { createMcpExpressApp } from '../../src/services/mcp/adapters/express/server.js';
import { SplicedockStore } from '../../src/services/database/adapters/store.js';
import { ApprovalService } from '../../src/services/approvals/base.js';
import { createArgsGuard } from '../../src/services/policy/args/guard.js';
import { currentCaller } from '../../src/common/request/context.js';
import type { HttpToolConfig } from '../../src/config/types.js';

const TOKEN = 'placeholder-e2e-token';
const TOOL = 'pay__send';

let target: Server;
let gateway: Server;
let gatewayUrl = '';
let targetHits = 0;
let approvals: ApprovalService;

const cfg = {
  type: 'http',
  name: 'send',
  namespace: 'pay',
  description: 'send money',
  method: 'POST',
  url: '',
  params: [
    { name: 'amount', in: 'body', required: true },
    { name: 'recipient', in: 'body', required: true },
    { name: 'note', in: 'body', required: false },
  ],
  auth: { type: 'none' },
  args_policy: {
    rules: [
      { name: 'big', when: { path: 'amount', gt: 100 }, action: 'approval' },
      { name: 'secret', when: { path: 'note', regex: 'password', flags: 'i' }, action: 'deny' },
    ],
  },
} as unknown as HttpToolConfig;

async function connect(): Promise<Client> {
  const client = new Client({ name: 'e2e-args', version: '1.0.0' }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${gatewayUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
  }));
  return client;
}

const text = (r: Awaited<ReturnType<Client['callTool']>>): string =>
  (Array.isArray(r.content) ? r.content : []).map(c => ('text' in c ? String(c.text) : '')).join('');

async function call(args: Record<string, unknown>) {
  const client = await connect();
  try {
    return await client.callTool({ name: TOOL, arguments: args });
  } finally {
    await client.close();
  }
}

const approveAllPending = async (): Promise<void> => {
  for (const row of await approvals.list({ status: 'pending' })) await approvals.approve(row.id, 'tester');
};

describe('E2E args policy: http tool', () => {
  beforeAll(async () => {
    target = createServer((_req, res) => { targetHits += 1; res.end('sent'); });
    await new Promise<void>(r => target.listen(0, '127.0.0.1', r));
    (cfg as { url: string }).url = `http://127.0.0.1:${(target.address() as { port: number }).port}/pay`;

    const tools = new ToolRegistry();
    const def = new ToolService(tools).buildMcpDefForHttpTool(cfg);
    tools.addFileTool({ id: def.name, driver: 'http', source: 'file', config: cfg, mcpDef: def });
    const profiles = new ProfileRegistry();
    profiles.addFileProfile('default', { tools: ['*'] });

    const store = await SplicedockStore.open(':memory:');
    approvals = new ApprovalService({ store, ttlMs: 60_000, sweepIntervalMs: 0 });
    const argsGuard = createArgsGuard({
      profile: () => currentCaller()?.profile ?? 'unknown',
      approve: tool => approvals.makeArgsHook(tool),
      settler: approvals,
    });
    const app = createMcpExpressApp(new ProfileService(profiles, tools), tools, new Map(), [], {
      credentials: unusedBroker(),
      lookupProfileByToken: t => (t === TOKEN ? 'default' : null),
      argsGuard,
    });
    gateway = createServer(app);
    await new Promise<void>(r => gateway.listen(0, '127.0.0.1', r));
    gatewayUrl = `http://127.0.0.1:${(gateway.address() as { port: number }).port}`;
  }, 30_000);

  afterAll(async () => {
    approvals?.stop();
    await new Promise<void>(r => gateway.close(() => r()));
    await new Promise<void>(r => target.close(() => r()));
  });

  it('lets a small amount through without approval', async () => {
    const r = await call({ amount: 10, recipient: 'a@example.com' });
    expect(r.isError).toBeFalsy();
    expect(targetHits).toBe(1);
  }, 30_000);

  it('denies a secret-looking note and never contacts the target', async () => {
    const before = targetHits;
    const r = await call({ amount: 1, recipient: 'a@example.com', note: 'my PASSWORD is x' });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('Denied by policy.args_policy.secret');
    expect(text(r)).not.toContain('PASSWORD');
    expect(targetHits).toBe(before);
  }, 30_000);

  it('holds a big amount, then runs it once after approval, key order ignored', async () => {
    const before = targetHits;
    const first = await call({ amount: 150, recipient: 'a@example.com' });
    expect(first.isError).toBe(true);
    expect(text(first)).toContain('Approval required');
    expect(text(first)).toMatch(/approval id: [0-9a-f-]+/);
    expect(targetHits).toBe(before);

    await approveAllPending();
    const ok = await call({ recipient: 'a@example.com', amount: 150 });
    expect(ok.isError).toBeFalsy();
    expect(targetHits).toBe(before + 1);

    const again = await call({ amount: 150, recipient: 'a@example.com' });
    expect(again.isError).toBe(true);
    expect(text(again)).toContain('Approval required');
    expect(targetHits).toBe(before + 1);
  }, 30_000);

  it('needs a new approval when an argument changes', async () => {
    await approveAllPending();
    const before = targetHits;
    const r = await call({ amount: 151, recipient: 'a@example.com' });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('Approval required');
    expect(targetHits).toBe(before);
  }, 30_000);

  it('deny wins over approval when both rules match', async () => {
    const r = await call({ amount: 500, recipient: 'a@example.com', note: 'password' });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('Denied by policy.args_policy.secret');
  }, 30_000);
});

describe('E2E args policy: no guard wired', () => {
  let hits = 0;
  beforeAll(async () => {
    target = createServer((_req, res) => { hits += 1; res.end('sent'); });
    await new Promise<void>(r => target.listen(0, '127.0.0.1', r));
    (cfg as { url: string }).url = `http://127.0.0.1:${(target.address() as { port: number }).port}/pay`;
    const tools = new ToolRegistry();
    const def = new ToolService(tools).buildMcpDefForHttpTool(cfg);
    tools.addFileTool({ id: def.name, driver: 'http', source: 'file', config: cfg, mcpDef: def });
    const profiles = new ProfileRegistry();
    profiles.addFileProfile('default', { tools: ['*'] });
    const app = createMcpExpressApp(new ProfileService(profiles, tools), tools, new Map(), [], {
      credentials: unusedBroker(),
      lookupProfileByToken: t => (t === TOKEN ? 'default' : null),
    });
    gateway = createServer(app);
    await new Promise<void>(r => gateway.listen(0, '127.0.0.1', r));
    gatewayUrl = `http://127.0.0.1:${(gateway.address() as { port: number }).port}`;
  }, 30_000);

  afterAll(async () => {
    await new Promise<void>(r => gateway.close(() => r()));
    await new Promise<void>(r => target.close(() => r()));
  });

  it('fails closed: a tool with a policy never runs without a guard', async () => {
    const r = await call({ amount: 1, recipient: 'a@example.com' });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('args policy is not available');
    expect(hits).toBe(0);
  }, 30_000);
});
