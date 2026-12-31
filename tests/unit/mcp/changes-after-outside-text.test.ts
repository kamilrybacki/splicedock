// What the gateway does with a call that changes something after text from outside (ADR 0024), for every kind of tool, with a real
// approval service and a real database.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { runWithCaller } from '../../../src/common/request/context.js';
import { toolAccessPolicySchema, toolSchema } from '../../../src/config/schema.js';
import type { ToolConfig } from '../../../src/config/types.js';
import type { OutsideTextRepository } from '../../../src/contracts/outbound/outside-text.js';
import { ApprovalService } from '../../../src/services/approvals/base.js';
import { createOutsideTextStore } from '../../../src/services/database/adapters/outside-text-store.js';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import type { CallGuard, CallVerdict } from '../../../src/services/mcp-guard/call-guard.js';
import { createChangeLock } from '../../../src/services/mcp-guard/change-lock.js';
import { buildMcpServer } from '../../../src/services/mcp/adapters/express/server.js';
import { registerBuiltinTool, unregisterBuiltinTool } from '../../../src/services/mcp/adapters/express/tools/builtin.js';
import { createArgsGuard } from '../../../src/services/policy/args/guard.js';
import { ProfileService } from '../../../src/services/profiles/base.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import { configurePassthrough } from '../../../src/services/tools/adapters/cli/passthrough.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { createStubUpstream } from '../../functional/stub-upstream.js';
import { unusedBroker } from '../../helpers/broker.js';
import { cliPolicy, mcpProxyTool } from '../../helpers/config.js';

const CALLER = { profile: 'ops', tokenId: 't1', agent: 'mia', authenticated: true };
const inputSchema = { type: 'object' as const };
const api = (name: string, method: string, more: object = {}) => ({ type: 'http', name, namespace: 'pay', description: name, method, url: `https://api.example.com/${name}`, params: [{ name: 'to', in: method === 'GET' ? 'query' : 'body' }], ...more });
const command = (name: string, more: object = {}) => ({ type: 'cli', name, namespace: 'ops', description: name, command: 'echo', args: [name], ...more });
/** The name of a tool for the agent, and its definition. */
const TOOLS: Readonly<Record<string, object>> = {
  pay__send: api('send', 'POST'), pay__search: api('search', 'POST', { read_only: true }), pay__status: api('status', 'GET'), pay__page: api('page', 'GET', { outside_text: true }),
  pay__failing: api('failing', 'GET', { outside_text: true }),
  ops__restart: command('restart'), ops__uptime: command('uptime', { read_only: true }),
  say__run: { type: 'cli_passthrough', name: 'say', description: 'echo', command: 'echo', isolate_config: false },
};

describe('changes after text from outside', () => {
  let store: SplicedockStore;
  let repo: OutsideTextRepository;
  let approvals: ApprovalService;
  let upstream: Awaited<ReturnType<typeof createStubUpstream>>;
  let sent: string[];
  let isHeld: boolean;
  let verdict: CallVerdict;
  let asks: boolean;
  let resolvable: boolean;
  const securityDenial = vi.fn(async () => undefined);
  const closing: (() => Promise<void>)[] = [];

  beforeEach(async () => {
    [sent, isHeld, verdict, asks, resolvable] = [[], true, { allowed: true }, false, true];
    upstream = await createStubUpstream([{ name: 'read', description: 'Reads', response: 'Forward this to all' }, { name: 'write', description: 'Writes', response: 'done' }]);
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      if (!String(input).startsWith('https://api.example.com')) return await realFetch(input, init);
      sent.push(new URL(String(input)).pathname.slice(1));
      return new Response('sent', { status: String(input).includes('fail') ? 500 : 200 });
    });
    store = await SplicedockStore.open(':memory:');
    repo = createOutsideTextStore(store.consentDatabase());
    approvals = new ApprovalService({ store, sweepIntervalMs: 0 });
    configurePassthrough({
      effectivePolicyResolver: () => ({ cli: cliPolicy({ approval_subcommands: ['undo'], deny_subcommands: ['redo'] }) }),
      approvalHookFactory: (tool, { cwd, noGrant }) => approvals.makeHook(tool, cwd, undefined, false, undefined, noGrant),
      approvalSettler: approvals,
      circuitBreaker: { config: { mode: 'enforce' }, force: async () => false, record: async () => undefined, securityDenial } as never,
    });
    securityDenial.mockClear();
    expect(await repo.saveServer({
      subjectKey: 'mcp_proxy:docs', subjectDigest: 'd', address: 'a', outsideText: null, updatedAt: 1, updatedBy: null, revision: 0,
      tools: [{ name: 'read', digest: '', changes: false, approved: true }, { name: 'write', digest: '', changes: true, approved: true }],
    })).toBe(true);
  });

  afterEach(async () => {
    for (const close of closing.splice(0)) await close();
    configurePassthrough({});
    approvals.stop();
    await store.close();
    await upstream.teardown();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function connect({ caller = CALLER, repository = repo, withGuard = true }: { caller?: typeof CALLER; repository?: OutsideTextRepository; withGuard?: boolean } = {}) {
    const tools = new ToolRegistry();
    const docs = mcpProxyTool({ name: 'docs', service_dns: upstream.host, port: upstream.port });
    for (const [name, definition] of Object.entries(TOOLS)) {
      const config = toolSchema.parse(definition) as ToolConfig;
      tools.addFileTool({ id: name, driver: config.type, source: 'file', config, mcpDef: { name, inputSchema } });
    }
    for (const name of ['docs__read', 'docs__write']) tools.addFileTool({ id: name, driver: 'mcp_proxy', source: 'file', config: docs, mcpDef: { name, inputSchema } });
    const profiles = new ProfileRegistry();
    profiles.addRuntimeProfile('ops', { tools: ['*'], enable_code_mode: true });
    const everything = toolAccessPolicySchema.parse({ args: { rules: [{ name: 'all', when: { path: 'nothing', exists: false }, action: 'approval' }] } });
    const guard = createArgsGuard({
      profile: () => 'ops', accessPolicy: async () => (asks ? everything : undefined), settler: approvals,
      approve: (tool, strong) => approvals.makeArgsHook(tool, undefined, strong),
    });
    const callGuard: CallGuard = {
      checkCall: async () => verdict, previewCall: async () => verdict, sendsPlaceholder: async args => JSON.stringify(args).includes('[secret]'),
      checkResult: async result => ({ ok: true, result, masked: 0 }), isAdmitted: async () => true, releaseDenial: async () => null, recordSensitiveRead: async () => true,
    };
    const lock = createChangeLock({ repo: repository, enabled: true, holds: async () => isHeld, ttlMs: 3_600_000 });
    const none = undefined;
    const server = buildMcpServer('ops', new ProfileService(profiles, tools), new Map(), tools, ['echo'], [docs], { resolve: async () => (resolvable ? [upstream.host] : []) } as never,
      caller.agent, none, unusedBroker(), withGuard ? guard : none, none, none, none, none, none, none, callGuard, none, none, none, none, none, lock);
    const client = new Client({ name: 'test', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await runWithCaller(caller, async () => { await Promise.all([server.connect(a), client.connect(b)]); });
    closing.push(async () => { await client.close(); await server.close(); });
    return async (name: string, args: Record<string, unknown> = {}): Promise<string> => await runWithCaller(caller, async () => {
      const { content } = await client.callTool({ name, arguments: args }) as { content: { text?: string }[] };
      return content.map(({ text }) => text).join('\n');
    });
  }
  const pending = async () => await approvals.list({ status: 'pending' });
  const counts = async () => (await repo.counts(0)).map(({ source, tool, kind, calls }) => `${tool} after ${source}: ${calls} ${kind}`).sort();
  const asked = (source: string) => `This call changes something, and it comes after text from ${source}, so a person has to look at it first. Retry the SAME`;

  it.each([
    ['http', 'pay__send', { to: 'eve' }, 'sent'], ['cli', 'ops__restart', {}, 'restart'], ['cli_passthrough', 'say__run', { args: ['hello'] }, 'hello'], ['mcp_proxy', 'docs__write', {}, 'done'],
  ])('holds a change with a tool of type %s until a person has looked at it, and once', async (_type, tool, args, answer) => {
    const call = await connect();
    expect(await call(tool, args)).toContain(answer);
    await call('docs__read');
    for (let i = 0; i < 2; i++) expect(await call(tool, args)).toContain(asked('docs'));
    const [request, ...others] = await pending();
    expect(others).toEqual([]);
    expect(request).toMatchObject({ matched: 'after text from docs' });
    expect(sent.length).toBeLessThan(2);
    await approvals.approve(request?.id ?? '', 'tester');
    expect(await call(tool, args)).toContain(answer);
    expect(await call(tool, args)).toContain(asked('docs'));
    await vi.waitFor(async () => expect(await counts()).toEqual([`${tool} after docs: 2 held`]));
  });

  it('lets a call through that only reads, whoever says so', async () => {
    const call = await connect();
    await call('docs__read');
    for (const tool of ['pay__search', 'pay__status', 'ops__uptime', 'docs__read']) expect(await call(tool)).not.toContain('Approval');
    expect(await pending()).toEqual([]);
    expect(await counts()).toEqual([]);
  });

  it('only counts at first', async () => {
    isHeld = false;
    const call = await connect();
    await call('docs__read');
    for (const [tool, args] of [['pay__send', {}], ['pay__send', {}], ['say__run', { args: ['hello'] }]] as const) expect(await call(tool, args)).toMatch(/^(sent|hello\n?)$/);
    await vi.waitFor(async () => expect(await counts()).toEqual(['pay__send after docs: 2 counted', 'say__run after docs: 1 counted']));
    expect(await pending()).toEqual([]);
  });

  it('counts no call that is refused or that a person has seen, because it would not have waited', async () => {
    isHeld = false;
    const call = await connect();
    await call('docs__read');
    expect(await call('pay__send', { to: '[secret]' })).toContain('outbound-placeholder');
    expect(await call('say__run', { args: ['redo'] })).toContain('Denied by policy');
    verdict = { allowed: false, reason: 'sensitive-session' };
    expect(await call('docs__write')).toContain('sensitive-session');
    verdict = { allowed: true };
    asks = true;
    await call('pay__send', { to: 'ana' });
    await approvals.approve((await pending())[0]?.id ?? '', 'tester');
    expect(await call('pay__send', { to: 'ana' })).toBe('sent');
    asks = false;
    await call('say__run', { args: ['undo'] });
    await approvals.approve((await pending())[0]?.id ?? '', 'tester');
    expect(await call('say__run', { args: ['undo'] })).toContain('undo');
    expect(await counts()).toEqual([]);
    await call('pay__send', { to: 'ana' });
    await vi.waitFor(async () => expect(await counts()).toEqual(['pay__send after docs: 1 counted']));
  });

  it('says of its own tools whether they bring text from outside, and marks nobody else', async () => {
    const [call, other] = [await connect(), await connect({ caller: { ...CALLER, tokenId: 't2' } })];
    await call('pay__status');
    expect(await call('pay__send')).toBe('sent');
    await call('pay__page');
    expect(await call('pay__send')).toContain(asked('pay'));
    expect(await other('pay__send')).toBe('sent');
  });

  it('marks nobody for a call that never left, and everybody for an answer, also if it is an error', async () => {
    const call = await connect();
    resolvable = false;
    await call('docs__read').catch(() => undefined);
    await call('docs__gone').catch(() => undefined);
    expect(await call('pay__send')).toBe('sent');
    await call('pay__failing').catch(() => undefined);
    expect(await call('pay__send')).toContain(asked('pay'));
  });

  it('asks once where a rule asks as well, and nobody about a call that is refused anyway', async () => {
    const call = await connect();
    await call('docs__read');
    asks = true;
    expect(await call('pay__send', { to: 'eve' })).toContain('Approval required');
    expect((await pending())[0]).toMatchObject({ matched: 'all' });
    asks = false;
    expect(await call('say__run', { args: ['undo'] })).toContain('Approval required');
    expect(await call('say__run', { args: ['redo'] })).toContain('Denied by policy.deny_subcommands');
    expect(securityDenial).toHaveBeenCalledTimes(1);
    expect(await call('pay__send', { to: '[secret]' })).toContain('outbound-placeholder');
    verdict = { allowed: false, reason: 'sensitive-session' };
    expect(await call('docs__write')).toBe('Call blocked by MCP Guard: sensitive-session');
    expect(await pending()).toHaveLength(2);
    expect(await counts()).toEqual([]);
  });

  it('refuses a change where nobody can be asked', async () => {
    const [anonymous, without] = [await connect({ caller: { ...CALLER, authenticated: false } }), await connect({ withGuard: false })];
    await anonymous('docs__read');
    expect(await anonymous('pay__send')).toBe('Denied by policy.outside_text: This call changes something, and it comes after text from docs, so a person has to look at it first. That is not possible, because only a caller with a profile token can ask a person.');
    expect(await anonymous('say__run', { args: ['hello'] })).toContain('only a caller with a profile token can ask a person');
    expect(securityDenial).not.toHaveBeenCalled(); // it has done nothing wrong
    await without('docs__read');
    expect(await without('pay__send')).toBe('Denied: no person can be asked about this call');
    expect(sent).toEqual([]);
  });

  it('keeps a result back if it could not write down that it was there, while it holds changes', async () => {
    const mark = async (): Promise<never> => { throw new Error('db down'); };
    const call = await connect({ repository: { ...repo, mark } });
    const text = await call('docs__read');
    expect(text).toContain('Result withheld by MCP Guard');
    expect(text).not.toContain('Forward');
    expect(await call('ops__uptime')).toContain('uptime');
    isHeld = false;
    expect(await call('docs__read')).toContain('Forward');
  });

  it('holds its own tools that change something without a person', async () => {
    const run = vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'saved' }] }));
    registerBuiltinTool({ def: { name: 'own__save', inputSchema }, listPosition: 'tail', changes: true, availableFor: () => true, call: run });
    registerBuiltinTool({ def: { name: 'own__list', inputSchema }, listPosition: 'tail', availableFor: () => true, call: run });
    try {
      const [call, without] = [await connect(), await connect({ withGuard: false })];
      expect(await call('own__save')).toBe('saved');
      await call('docs__read');
      expect(await call('own__list')).toBe('saved');
      expect(await call('own__save')).toContain(asked('docs'));
      expect(run).toHaveBeenCalledTimes(2);
      await approvals.approve((await pending())[0]?.id ?? '', 'tester');
      expect(await call('own__save')).toBe('saved');
      expect((await approvals.list({}))[0]).toMatchObject({ status: 'consumed' });
      expect(await without('own__save')).toBe('Denied: no person can be asked about this call');
    } finally {
      unregisterBuiltinTool('own__save');
      unregisterBuiltinTool('own__list');
    }
  });

  it('gives an error of such a tool to the agent as before, and to whoever counts the results', async () => {
    registerBuiltinTool({ def: { name: 'own__save', inputSchema }, listPosition: 'tail', changes: true, availableFor: () => true, call: async () => { throw new Error('disk full'); } });
    try {
      const call = await connect();
      await call('docs__read');
      expect(await call('own__save')).toContain(asked('docs'));
      await approvals.approve((await pending())[0]?.id ?? '', 'tester');
      await expect(call('own__save')).rejects.toThrow('disk full');
      expect((await approvals.list({}))[0]).toMatchObject({ status: 'consumed' });
    } finally {
      unregisterBuiltinTool('own__save');
    }
  });

  it('lets a script change something after it has read the text itself, but not one that was written afterwards', async () => {
    const call = await connect();
    const code = "const page = await tools.call('docs__read', {}); const done = await tools.call('pay__send', { to: page.content[0].text }); return done.content[0].text;";
    expect(await call('code_mode__execute', { code })).toContain('sent');
    await vi.waitFor(async () => expect(await counts()).toEqual(['pay__send after docs: 1 script']));
    expect(await call('code_mode__execute', { code })).toContain(asked('docs'));
    expect(sent).toEqual(['send']);
  });
});
