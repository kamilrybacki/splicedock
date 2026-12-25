// When an approval for an `args` rule is spent and when the caller gets it back,
// for every kind of tool, with a real approval service.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { runWithCaller } from '../../../src/common/request/context.js';
import { toolAccessPolicySchema, toolSchema } from '../../../src/config/schema.js';
import type { CliToolConfig, HttpToolConfig } from '../../../src/config/types.js';
import { ApprovalService } from '../../../src/services/approvals/base.js';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { buildMcpServer } from '../../../src/services/mcp/adapters/express/server.js';
import { createArgsGuard } from '../../../src/services/policy/args/guard.js';
import { ProfileService } from '../../../src/services/profiles/base.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import { configurePassthrough } from '../../../src/services/tools/adapters/cli/passthrough.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { createStubUpstream } from '../../functional/stub-upstream.js';
import { unusedBroker } from '../../helpers/broker.js';
import { cliPassthroughTool, cliPolicy, mcpProxyTool } from '../../helpers/config.js';

const CALLER = { profile: 'ops', tokenId: 't1', agent: null, authenticated: true };
const inputSchema = { type: 'object' as const };

const http = toolSchema.parse({
  type: 'http', name: 'send', namespace: 'pay', description: 'Send', method: 'POST', url: 'https://api.example.com/items',
  params: [{ name: 'amount', in: 'body', required: true }], auth: { type: 'bearer', token: { from: 'env:SETTLEMENT_TEST_CREDENTIAL' } },
}) as HttpToolConfig;
const cli = (name: string, command: string): CliToolConfig => toolSchema.parse({
  type: 'cli', name, namespace: 'ops', description: name, command, args: ['-e', 'process.exit(Number(process.argv[1]))', '{code}'],
  params: [{ name: 'code', in: 'body', required: true }], env: [],
}) as CliToolConfig;
const passthrough = cliPassthroughTool({ name: 'say', description: 'echo', command: 'echo', env: [], isolate_config: false });

describe('approvals of args rules', () => {
  let store: SplicedockStore;
  let approvals: ApprovalService;
  let client: Client;
  let sent: number;
  let port: number;
  let resolvable: boolean;
  let upstream: Awaited<ReturnType<typeof createStubUpstream>>;
  let close: () => Promise<void>;

  beforeEach(async () => {
    sent = 0;
    resolvable = true;
    upstream = await createStubUpstream([{ name: 'write', description: 'Write', response: 'done' }]);
    ({ port } = upstream);
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      if (!String(input).startsWith('https://api.example.com')) return await realFetch(input, init);
      sent++;
      return new Response('sent');
    });
    store = await SplicedockStore.open(':memory:');
    approvals = new ApprovalService({ store, sweepIntervalMs: 0 });
    configurePassthrough({
      effectivePolicyResolver: () => ({ cli: cliPolicy({ approval_subcommands: ['undo'], deny_subcommands: ['redo'] }) }),
      approvalHookFactory: (tool, { cwd }) => approvals.makeHook(tool, cwd),
      approvalSettler: approvals,
    });
    const tools = new ToolRegistry();
    const docs = mcpProxyTool({ name: 'docs', service_dns: upstream.host, port });
    tools.addFileTool({ id: 'pay__send', driver: 'http', source: 'file', config: http, mcpDef: { name: 'pay__send', inputSchema } });
    for (const [name, command] of [['exit', 'node'], ['gone', 'splicedock-no-such-command']] as const) {
      tools.addFileTool({ id: `ops__${name}`, driver: 'cli', source: 'file', config: cli(name, command), mcpDef: { name: `ops__${name}`, inputSchema } });
    }
    tools.addFileTool({ id: 'say__run', driver: 'cli_passthrough', source: 'file', config: passthrough, mcpDef: { name: 'say__run', inputSchema } });
    tools.addFileTool({ id: 'docs__write', driver: 'mcp_proxy', source: 'file', config: docs, mcpDef: { name: 'docs__write', inputSchema } });
    const profiles = new ProfileRegistry();
    profiles.addRuntimeProfile('ops', { tools: ['*'] });
    const everything = toolAccessPolicySchema.parse({ args: { rules: [{ name: 'all', when: { path: 'nothing', exists: false }, action: 'approval' }] } });
    const guard = createArgsGuard({
      profile: () => 'ops', accessPolicy: async () => everything, settler: approvals,
      approve: (tool, strong) => approvals.makeArgsHook(tool, undefined, strong),
    });
    const server = buildMcpServer('ops', new ProfileService(profiles, tools), new Map(), tools, ['node', 'echo', 'splicedock-no-such-command'], [docs],
      { resolve: async () => (resolvable ? [upstream.host] : []) } as never, undefined, undefined, unusedBroker(), guard);
    client = new Client({ name: 'test', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await runWithCaller(CALLER, async () => { await Promise.all([server.connect(a), client.connect(b)]); });
    close = async () => { await client.close(); await server.close(); };
  });

  afterEach(async () => {
    await close();
    configurePassthrough({});
    approvals.stop();
    await store.close();
    await upstream.teardown();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const call = async (name: string, args: Record<string, unknown>) =>
    await runWithCaller(CALLER, () => client.callTool({ name, arguments: args }).catch((error: Error) => ({ isError: true, content: [{ type: 'text', text: error.message }] })));
  const approveAll = async (): Promise<void> => {
    for (const row of await approvals.list({ status: 'pending' })) await approvals.approve(row.id, 'tester');
  };
  /** Holds the call, approves it and makes it again. */
  const approved = async (name: string, args: Record<string, unknown>) => {
    expect(JSON.stringify((await call(name, args)).content)).toContain('Approval required');
    await approveAll();
    return await call(name, args);
  };
  const statuses = async (): Promise<string[]> => (await approvals.list({})).map(row => `${row.tool} ${row.status}`).sort();

  it('http: a missing credential keeps it, the request spends it', async () => {
    const failed = await approved('pay__send', { amount: '5' });
    expect(failed.isError).toBe(true);
    expect(sent).toBe(0);
    expect(await statuses()).toEqual(['pay__send approved']);

    vi.stubEnv('SETTLEMENT_TEST_CREDENTIAL', 'placeholder');
    expect((await call('pay__send', { amount: '5' })).isError).toBeFalsy();
    expect(sent).toBe(1);
    expect(await statuses()).toEqual(['pay__send consumed']);
  });

  it('http: null is a parameter that was left out, for the rule and for the request', async () => {
    vi.stubEnv('SETTLEMENT_TEST_CREDENTIAL', 'placeholder');
    expect((await approved('pay__send', { amount: '5', note: null })).isError).toBeFalsy();
    expect(await approvals.list({})).toMatchObject([{ status: 'consumed', argv: ['{"amount":"5"}'] }]);
  });

  it.each<[string, string, Record<string, unknown>, string]>([
    ['http, without a parameter', 'pay__send', {}, "Missing required parameter 'amount'"],
    ['http, with null for it', 'pay__send', { amount: null }, "Missing required parameter 'amount'"],
    ['cli, without a parameter', 'ops__exit', {}, "Missing required parameter 'code'"],
    ['cli, with a parameter that is too long', 'ops__exit', { code: '€'.repeat(50_000) }, "'{code}' has more than 131071 bytes. The system starts no command with it"],
    ['cli_passthrough, which a cli rule denies', 'say__run', { args: ['redo'] }, "Denied by policy.deny_subcommands: subcommand 'redo' is denied"],
    ['cli_passthrough, without its list', 'say__run', {}, "'args' must be an array of strings"],
  ])('asks nobody about a call that cannot run: %s', async (_name, tool, args, text) => {
    expect(await call(tool, args)).toMatchObject({ isError: true, content: [{ text }] });
    expect(await approvals.list({})).toEqual([]);
    expect(sent).toBe(0);
  });

  it('cli: a command that cannot start keeps it, a started one spends it', async () => {
    expect((await approved('ops__gone', { code: '0' })).isError).toBe(true);
    expect(await statuses()).toEqual(['ops__gone approved']);

    expect((await approved('ops__exit', { code: '3' })).isError).toBe(true);
    expect(await statuses()).toEqual(['ops__exit consumed', 'ops__gone approved']);
    expect(JSON.stringify((await call('ops__exit', { code: '3' })).content)).toContain('Approval required');
  });

  it('cli_passthrough: it survives while a cli rule holds the same call', async () => {
    const args = { args: ['undo'] };
    expect(JSON.stringify((await approved('say__run', args)).content)).toContain('Approval required'); // the `cli` rule
    expect(await statuses()).toEqual(['say pending', 'say__run approved']);

    await approveAll();
    expect((await call('say__run', args)).isError).toBeFalsy();
    expect(await statuses()).toEqual(['say consumed', 'say__run consumed']);
  });

  it('mcp_proxy: a server that cannot be reached keeps it, the request spends it', async () => {
    resolvable = false;
    expect((await approved('docs__write', { n: 1 })).isError).toBe(true);
    expect(await statuses()).toEqual(['docs__write approved']);

    resolvable = true;
    expect((await call('docs__write', { n: 1 })).content).toEqual([{ type: 'text', text: 'done' }]);
    expect(await statuses()).toEqual(['docs__write consumed']);
  });
});
