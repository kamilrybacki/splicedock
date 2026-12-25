// Code Mode preflight on the MCP server with a real argument guard and approval
// service: which calls leave the gateway, and what the audit log says about them.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { runWithCaller } from '../../../src/common/request/context.js';
import { logger } from '../../../src/common/logger.js';
import { toolAccessPolicySchema, toolSchema } from '../../../src/config/schema.js';
import { ApprovalService } from '../../../src/services/approvals/base.js';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { buildMcpServer } from '../../../src/services/mcp/adapters/express/server.js';
import { createArgsGuard } from '../../../src/services/policy/args/guard.js';
import { ProfileService } from '../../../src/services/profiles/base.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import { ToolService } from '../../../src/services/tools/base.js';
import type { ToolCallRecord } from '../../../src/services/tools/hooks.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import type { HttpToolConfig } from '../../../src/config/types.js';
import { createStubUpstream } from '../../functional/stub-upstream.js';
import { unusedBroker } from '../../helpers/broker.js';
import { mcpProxyTool } from '../../helpers/config.js';

const CALLER = { profile: 'ops', tokenId: 't1', agent: null, authenticated: true };
const API = 'https://api.example.com/items';
const MOCK = 'http://127.0.0.1:9/mock';
const REVIEW = 'http://127.0.0.1:9/review';

const post = toolSchema.parse({
  type: 'http', name: 'send', namespace: 'pay', description: 'Send money', method: 'POST', url: API,
  params: [{ name: 'amount', in: 'body', required: true }], auth: { type: 'none' },
}) as HttpToolConfig;
const policy = toolAccessPolicySchema.parse({ args: { rules: [
  { name: 'big', when: { path: 'amount', regex: '^[0-9]{3,}$' }, action: 'approval' },
  { name: 'never', when: { path: 'amount', equals: '0' }, action: 'deny' },
] } });

const pay = (...amounts: string[]): string =>
  `${amounts.map(a => `await tools.call("pay__send", {amount: "${a}"});`).join('\n')}\nreturn "done";`;

describe('Code Mode preflight with argument rules', () => {
  let store: SplicedockStore;
  let approvals: ApprovalService;
  let sent: string[];
  let records: ToolCallRecord[];
  let audit: string[];
  let review: boolean;
  let policyMs: number;
  let run: (code: string) => Promise<{ isError: boolean; text: string }>;
  let close: () => Promise<void>;

  beforeEach(async () => {
    sent = []; records = []; audit = []; review = true; policyMs = 0;
    vi.stubEnv('SPLICEDOCK_CODE_MODE_PREFLIGHT', 'enforce');
    vi.stubEnv('SPLICEDOCK_CODE_MODE_PREFLIGHT_PROFILES', 'ops');
    vi.stubEnv('SPLICEDOCK_CODE_MODE_MOCK_URL', MOCK);
    vi.stubEnv('SPLICEDOCK_CODE_MODE_REVIEW_URL', REVIEW);
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === MOCK) return Response.json({ status: 200, body: 'mock' });
      if (url === REVIEW) return Response.json({ decision: review ? 'allow' : 'deny' });
      sent.push((JSON.parse(String(init?.body)) as { amount: string }).amount);
      return new Response('paid');
    });

    store = await SplicedockStore.open(':memory:');
    approvals = new ApprovalService({ store, sweepIntervalMs: 0 });
    const tools = new ToolRegistry();
    const def = new ToolService(tools).buildMcpDefForHttpTool(post);
    tools.addFileTool({ id: def.name, driver: 'http', source: 'file', config: post, mcpDef: def });
    const profiles = new ProfileRegistry();
    profiles.addRuntimeProfile('ops', { tools: ['pay__*'], enable_code_mode: true });
    const guard = createArgsGuard({
      profile: () => 'ops',
      accessPolicy: async () => {
        if (policyMs) await new Promise(resolve => setTimeout(resolve, policyMs));
        return policy;
      },
      approve: (tool, strong) => approvals.makeArgsHook(tool, undefined, strong),
      settler: approvals,
      audit: entry => { audit.push(`${entry.decision} ${entry.rule ?? ''}`); },
    });
    const server = buildMcpServer('ops', new ProfileService(profiles, tools), new Map(), tools, [], undefined, undefined,
      undefined, undefined, unusedBroker(), guard, undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, [], undefined, record => { records.push(record); });
    const client = new Client({ name: 'test', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await runWithCaller(CALLER, async () => { await Promise.all([server.connect(a), client.connect(b)]); });
    run = async code => {
      const result = await runWithCaller(CALLER, () => client.callTool({ name: 'code_mode__execute', arguments: { code } }));
      return { isError: result.isError === true, text: (result.content as Array<{ text: string }>).map(c => c.text).join('\n') };
    };
    close = async () => { await client.close(); await server.close(); };
  });

  afterEach(async () => {
    await close();
    approvals.stop();
    await store.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const pending = async () => await approvals.list({ status: 'pending' });
  const approveAll = async (): Promise<void> => { for (const row of await pending()) await approvals.approve(row.id, 'tester'); };

  it('sends nothing until every approval of the script exists, then sends each call once', async () => {
    const script = pay('5', '100', '200');
    const first = await run(script);
    expect(first.isError).toBe(true);
    expect(first.text).toContain('nothing sent upstream');
    const [one, two] = await pending();
    for (const row of [one, two]) expect(first.text).toContain(`approval id: ${row?.id}`);
    expect(sent).toEqual([]);

    await approvals.approve(one!.id, 'tester');
    const second = await run(script);
    expect(second.text).toContain(`approval id: ${two?.id}`);
    expect(second.text).not.toContain(`approval id: ${one?.id}`);
    expect(sent).toEqual([]);

    await approveAll();
    expect(await run(script)).toMatchObject({ isError: false });
    expect(sent).toEqual(['5', '100', '200']);
    expect((await approvals.list({})).map(row => row.status)).toEqual(['consumed', 'consumed']);

    expect((await run(script)).text).toContain('Approval required');
    expect(sent).toHaveLength(3);
  });

  it('asks for one approval per call when two calls are equal', async () => {
    const script = pay('100', '100');
    await run(script);
    await approveAll();
    await run(script);
    expect(await pending()).toHaveLength(1);
    expect(sent).toEqual([]);
    await approveAll();
    expect(await run(script)).toMatchObject({ isError: false });
    expect(sent).toEqual(['100', '100']);
  });

  it('gives the approval back when the review refuses the run', async () => {
    const script = pay('100');
    await run(script);
    await approveAll();
    review = false;
    expect((await run(script)).text).toContain('did not authorize');
    expect((await approvals.list({})).map(row => row.status)).toEqual(['approved']);
    review = true;
    expect(await run(script)).toMatchObject({ isError: false });
    expect(sent).toEqual(['100']);
  });

  it('gives the approval back when a later call stops the simulation', async () => {
    await run(pay('100'));
    await approveAll();
    const refused = await run(pay('100', '0'));
    expect(refused.text).toContain('Denied by policy.args_policy.never');
    expect(refused.text).toContain('nothing sent upstream');
    expect((await approvals.list({})).map(row => row.status)).toEqual(['approved']);
    expect(sent).toEqual([]);
  });

  it('gives the approval back when it was found only after the script had failed', async () => {
    await run(pay('100'));
    await approveAll();
    policyMs = 30;
    const release = vi.spyOn(store, 'releaseApproval');
    const failed = await run('tools.call("pay__send", {amount: "100"}); throw new Error("typo");');
    expect(failed.text).toContain('typo');
    await vi.waitFor(() => { expect(release).toHaveBeenCalled(); });
    expect((await approvals.list({})).map(row => row.status)).toEqual(['approved']);
    policyMs = 0;
    expect(await run(pay('100'))).toMatchObject({ isError: false });
    expect(sent).toEqual(['100']);
  });

  it('records the calls it sent, not the simulated ones', async () => {
    const info = vi.spyOn(logger, 'info');
    await run(pay('5', '6'));
    expect(sent).toEqual(['5', '6']);
    expect(records.map(r => `${r.decision} ${r.tool}`)).toEqual(['allow send', 'allow send']);
    const lines = info.mock.calls.map(([message]) => message).filter(m => m.startsWith('tool call'));
    expect(lines).toEqual(['tool call simulated', 'tool call simulated', 'tool call', 'tool call']);
    info.mockRestore();
  });

  it('audits an approved call once', async () => {
    await run(pay('100'));
    await approveAll();
    audit = [];
    await run(pay('100'));
    expect(audit).toEqual(['allow args_policy.big']);
    expect(records).toHaveLength(1);
  });

  it('asks nobody in observe mode, which sends nothing', async () => {
    vi.stubEnv('SPLICEDOCK_CODE_MODE_PREFLIGHT', 'observe');
    expect((await run(pay('5', '100'))).text).toContain('simulation-only mode');
    expect(await pending()).toEqual([]);
    expect(records).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('shows why a script failed in the simulation', async () => {
    const failed = await run('return missing.value;');
    expect(failed.text).toMatch(/missing/);
    expect(failed.text).toContain('nothing sent upstream');
  });
});

describe('Code Mode preflight with an MCP server', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it('opens the connection when no call has used the server yet', async () => {
    const upstream = await createStubUpstream([{ name: 'read', description: 'Read', response: 'value' }]);
    vi.stubEnv('SPLICEDOCK_CODE_MODE_PREFLIGHT', 'enforce');
    vi.stubEnv('SPLICEDOCK_CODE_MODE_PREFLIGHT_PROFILES', 'ops');
    vi.stubEnv('SPLICEDOCK_CODE_MODE_MOCK_URL', MOCK);
    vi.stubEnv('SPLICEDOCK_CODE_MODE_REVIEW_URL', REVIEW);
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === MOCK) return Response.json({ result: { content: [{ type: 'text', text: 'mock' }] } });
      if (url === REVIEW) return Response.json({ decision: 'allow' });
      return await realFetch(input, init);
    });
    const config = mcpProxyTool({ name: 'docs', service_dns: upstream.host, port: upstream.port });
    const tools = new ToolRegistry();
    tools.addFileTool({ id: 'docs__read', driver: 'mcp_proxy', source: 'file', config, mcpDef: { name: 'docs__read', inputSchema: { type: 'object' } } });
    const profiles = new ProfileRegistry();
    profiles.addRuntimeProfile('ops', { tools: ['docs__*'], enable_code_mode: true });
    const drivers: Parameters<typeof buildMcpServer>[2] = new Map();
    const server = buildMcpServer('ops', new ProfileService(profiles, tools), drivers, tools, [], [config],
      { resolve: async () => [upstream.host] } as never, undefined, undefined, unusedBroker());
    const client = new Client({ name: 'test', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    try {
      await runWithCaller(CALLER, async () => { await Promise.all([server.connect(a), client.connect(b)]); });
      const result = await runWithCaller(CALLER, () => client.callTool({
        name: 'code_mode__execute', arguments: { code: 'return (await tools.call("docs__read", {})).content[0].text;' },
      }));
      expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
      expect(JSON.stringify(result.content)).toContain('value');
    } finally {
      await client.close();
      await server.close();
      for (const driver of drivers.values()) await driver.disconnect();
      await upstream.teardown();
    }
  });
});
