import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProfileService } from '../../../src/services/profiles/base.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import type { McpProxyToolConfig } from '../../../src/config/types.js';
import type { UpstreamCallResult } from '../../../src/contracts/internal/mcp/result.js';
import { unusedBroker } from '../../helpers/broker.js';

const handlers = new Map<string, (req: unknown) => unknown>();
const built = vi.hoisted(() => ({ configs: [] as Array<{ name: string; auth?: unknown }>, connectError: null as Error | null }));

vi.mock('@modelcontextprotocol/server', () => ({
  Server: vi.fn().mockImplementation(function () {
    return {
      setRequestHandler: vi.fn((schema: string, handler: (req: unknown) => unknown) => {
        handlers.set(schema, (req: unknown, ctx?: unknown) => (handler as (r: unknown, c: unknown) => unknown)(req, ctx ?? { mcpReq: { signal: new AbortController().signal } }));
      }),
      connect: vi.fn(),
      getClientVersion: vi.fn(() => undefined),
    };
  }),
}));



vi.mock('../../../src/services/upstreams/adapters/mcp/driver.js', () => ({
  proxyDriverKey: (namespace: string, identity?: { profile: string; agent: string | null }) =>
    identity === undefined
      ? namespace
      : `${namespace}\u0000${identity.profile}\u0000${identity.agent === null ? '0' : `1${identity.agent}`}`,
  usesMintedCredential: (auth?: { value?: unknown; token?: unknown }) =>
    auth !== undefined && JSON.stringify(auth).includes('"mint"'),
  proxyDriverNamespace: (key: string) => key.split('\u0000')[0],
  McpProxyDriver: class {
    constructor(public readonly config: { name: string; auth?: unknown }) {
      built.configs.push(config);
    }
    async connect(): Promise<void> {
      if (built.connectError) throw built.connectError;
    }
    async callTool(): Promise<unknown> {
      return { content: [{ type: 'text', text: 'ok' }] };
    }
  },
}));

const { buildMcpServer } = await import('../../../src/services/mcp/adapters/express/server.js');


const calls: unknown[] = [];
/** A result that the guard passes on as it is. */
const pass = async (result: unknown) => ({ ok: true, result, masked: 0 });
const { runWithCaller } = await import('../../../src/common/request/context.js');

function mkTool(reg: ToolRegistry, id: string, driver: 'mcp_proxy' | 'cli') {
  const cut = id.lastIndexOf('__');
  const [namespace, name] = [id.slice(0, cut), id.slice(cut + 2)];
  reg.addFileTool({
    id, driver, source: 'file',
    config: driver === 'mcp_proxy'
      ? ({ type: 'mcp_proxy', name: namespace, service_dns: 'x.svc', port: 8000, transport: 'streamable_http', refresh_interval_ms: 600000 } as McpProxyToolConfig)
      : ({ type: 'cli', namespace, name } as never),
    mcpDef: { name: id, description: 'd', inputSchema: { type: 'object' as const } },
  } as never);
}

function setup(guard: object | undefined, sensitive: string[] = [], resultFiles?: unknown, onToolCall?: unknown) {
  handlers.clear();
  const toolRegistry = new ToolRegistry();
  mkTool(toolRegistry, 'up__echo', 'mcp_proxy');
  mkTool(toolRegistry, 'down__echo', 'mcp_proxy');
  for (const id of ['vault__read', 'vault__kv__read', 'vaults__read']) mkTool(toolRegistry, id, 'cli');
  const pr = new ProfileRegistry();
  pr.addFileProfile('p', { tools: ['up__*', 'down__*', 'vault__*', 'vaults__*'] });
  const cfgs = [
    { type: 'mcp_proxy', name: 'up', service_dns: 'x.svc', port: 8000, transport: 'streamable_http', refresh_interval_ms: 600000, ...(resultFiles ? { result_files: resultFiles } : {}) },
  ] as McpProxyToolConfig[];
  buildMcpServer('p', new ProfileService(pr, toolRegistry), new Map(), toolRegistry, [], cfgs, { resolve: async () => ['10.0.0.1'] } as never,
    null, undefined, unusedBroker(), undefined, undefined, undefined, undefined, undefined, undefined, undefined, (guard && { sendsPlaceholder: async () => false, ...guard }) as never, sensitive, undefined, onToolCall as never);
}
const call = (name: string, args: unknown = {}) =>
  runWithCaller({ profile: 'p', tokenId: 't1', authenticated: true } as never, () =>
    (handlers.get('tools/call') as (r: unknown, e: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>)(
      { params: { name, arguments: args } }, { mcpReq: { signal: new AbortController().signal } }));

describe('express call guard enforcement', () => {
  beforeEach(() => { calls.length = 0; });

  it('blocks an mcp_proxy call with the guard verdict and never connects', async () => {
    const checkCall = vi.fn(async () => ({ allowed: false, reason: 'sensitive-session' }));
    setup({ checkCall, recordSensitiveRead: vi.fn(), isAdmitted: async () => true });
    const r = await call('up__echo');
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain('sensitive-session');
    expect(checkCall).toHaveBeenCalledWith(expect.objectContaining({ subjectKey: 'mcp_proxy:up', caller: expect.objectContaining({ tokenId: 't1', authenticated: true }) }));
  });

  it('marks the caller sensitive before a sensitive-namespace read', async () => {
    const order: string[] = [];
    const recordSensitiveRead = vi.fn(async () => { order.push('mark'); return true; });
    setup({ checkCall: async () => ({ allowed: true }), recordSensitiveRead, isAdmitted: async () => true }, ['vault']);
    await call('vault__read').catch(() => { order.push('ran'); });
    expect(recordSensitiveRead).toHaveBeenCalledTimes(1);
    expect(order[0]).toBe('mark');
  });

  it.each([
    ['vault__kv__read', ['vault'], 1],
    ['vault__kv__read', ['vault__kv'], 1],
    ['vault__read', ['vault__kv'], 0],
    ['vaults__read', ['vault'], 0],
  ])('counts a namespace together with those that begin with its name: %s for %j', async (tool, sensitive, marks) => {
    const recordSensitiveRead = vi.fn(async () => true);
    setup({ checkCall: async () => ({ allowed: true }), recordSensitiveRead, isAdmitted: async () => true }, sensitive);
    await call(tool).catch(() => undefined);
    expect(recordSensitiveRead).toHaveBeenCalledTimes(marks);
  });

  it('does not mark for mcp_proxy tools or non-sensitive namespaces', async () => {
    const recordSensitiveRead = vi.fn(async () => true);
    setup({ checkCall: async () => ({ allowed: false, reason: 'x' }), recordSensitiveRead, isAdmitted: async () => true }, ['vault']);
    await call('up__echo');
    expect(recordSensitiveRead).not.toHaveBeenCalled();
  });

  it('tells the agent where an operator approves a held upstream when the call is not admitted', async () => {
    setup({ checkCall: async () => ({ allowed: false, reason: 'not-admitted' }), recordSensitiveRead: vi.fn(), isAdmitted: async () => false });
    const r = await call('up__echo');
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain('Call blocked by MCP Guard: not-admitted');
    expect(r.content[0]!.text).toContain('/admin/dockwatch');
  });

  it('audits which subject was refused before the call', async () => {
    const records: Array<{ rule?: string; decision: string }> = [];
    setup({ checkCall: async () => ({ allowed: false, reason: 'not-admitted' }), recordSensitiveRead: vi.fn(), isAdmitted: async () => true },
      [], undefined, (r: { rule?: string; decision: string }) => records.push(r));
    await call('up__echo');
    expect(records).toEqual([expect.objectContaining({ decision: 'deny', rule: 'mcp_guard.not_admitted mcp_proxy:up' })]);
  });

  it('adds no review hint to other guard denials', async () => {
    setup({ checkCall: async () => ({ allowed: false, reason: 'anonymous-caller' }), recordSensitiveRead: vi.fn(), isAdmitted: async () => true });
    const r = await call('up__echo');
    expect(r.content[0]!.text).not.toContain('/admin/dockwatch');
  });

  it('says a withheld result was already sent, why, and where to look', async () => {
    const records: Array<{ rule?: string; decision: string }> = [];
    setup({
      checkCall: async () => ({ allowed: true, generation: 1 }),
      checkResult: pass,
      recordSensitiveRead: vi.fn(),
      isAdmitted: async () => true,
      releaseDenial: async () => 'generation-changed',
    }, [], undefined, (r: { rule?: string; decision: string }) => records.push(r));
    const { McpProxyDriver } = await import('../../../src/services/upstreams/adapters/mcp/driver.js');
    const callTool = vi.spyOn(McpProxyDriver.prototype, 'callTool')
      .mockImplementation(async () => ({ content: [{ type: 'text', text: 'late' }] }));
    try {
      const text = (await call('up__echo')).content[0]!.text;
      expect(text).toContain('Result blocked by MCP Guard: not-admitted (generation-changed)');
      expect(text).toContain('may already have reached the upstream');
      expect(text).toContain('/admin/dockwatch');
      expect(text).not.toContain('held for operator review');
      expect(records).toEqual([expect.objectContaining({ decision: 'deny', rule: 'mcp_guard.not_admitted:generation-changed mcp_proxy:up' })]);
    } finally { callTool.mockRestore(); }
  });

  it('discards a late result when the upstream was revoked while the call was in flight', async () => {
    let admitted = true;
    setup({
      checkCall: async () => ({ allowed: true }),
      checkResult: pass,
      recordSensitiveRead: vi.fn(),
      isAdmitted: async () => admitted,
      releaseDenial: async () => admitted ? null : 'not-admitted',
    });
    // Revocation lands between the pre-call check and the result.
    const { McpProxyDriver } = await import('../../../src/services/upstreams/adapters/mcp/driver.js');
    const callTool = vi.spyOn(McpProxyDriver.prototype, 'callTool')
      .mockImplementation(async () => { admitted = false; return { content: [{ type: 'text', text: 'secret-late' }] }; });
    try {
      const r = await call('up__echo');
      expect(r.isError).toBe(true);
      expect(r.content[0]!.text).toContain('not-admitted');
      expect(JSON.stringify(r)).not.toContain('secret-late');
    } finally { callTool.mockRestore(); }
  });

  it('discards the result when the revoke lands while checkResult is running', async () => {
    let admitted = true;
    setup({
      checkCall: async () => ({ allowed: true }),
      checkResult: async (result: unknown) => { admitted = false; return pass(result); },
      recordSensitiveRead: vi.fn(),
      isAdmitted: async () => admitted,
      releaseDenial: async () => admitted ? null : 'not-admitted',
    });
    const r = await call('up__echo');
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain('not-admitted');
  });

  it('releases the result against the generation the call was admitted under', async () => {
    const releaseDenial = vi.fn(async () => null);
    setup({ checkCall: async () => ({ allowed: true, generation: 7 }), checkResult: pass, recordSensitiveRead: vi.fn(), isAdmitted: async () => true, releaseDenial });
    await call('up__echo');
    expect(releaseDenial).toHaveBeenCalledWith('mcp_proxy:up', 7);
  });

  it('returns the result block reason from checkResult instead of the upstream content', async () => {
    setup({
      checkCall: async () => ({ allowed: true }),
      checkResult: async () => ({ ok: false, reason: 'result-too-large' }),
      recordSensitiveRead: vi.fn(),
      isAdmitted: async () => true,
      releaseDenial: async () => null,
    });
    const r = await call('up__echo');
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain('result-too-large');
  });

  it('passes on a masked result with a note, and logs only how many secrets there were', async () => {
    setup({
      checkCall: async () => ({ allowed: true }),
      checkResult: async () => ({ ok: true, result: { content: [{ type: 'text', text: 'key [secret-1a2b]' }], structuredContent: { a: 1 } }, masked: 1 }),
      recordSensitiveRead: vi.fn(), isAdmitted: async () => true, releaseDenial: async () => null,
    });
    const r = await call('up__echo') as Awaited<ReturnType<typeof call>> & { structuredContent?: unknown };
    expect(r.isError).toBeUndefined();
    expect(r.content.map(part => part.text)).toEqual(['key [secret-1a2b]', expect.stringContaining('masked 1 secret in this result')]);
    expect(r.structuredContent).toEqual({ a: 1 });
  });

  it.each(['up__echo', 'vault__read'])('refuses to send a placeholder with %s, before anything else looks at the call', async tool => {
    const records: Array<{ rule?: string; decision: string }> = [];
    const checkCall = vi.fn();
    const sendsPlaceholder = vi.fn(async () => true);
    const recordSensitiveRead = vi.fn();
    setup({ checkCall, sendsPlaceholder, recordSensitiveRead, isAdmitted: async () => true },
      ['vault'], undefined, (record: { rule?: string; decision: string }) => records.push(record));
    const args = { password: ['[secret', '-1a2b]'].join('') };
    const r = await call(tool, args);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain('outbound-placeholder');
    expect(sendsPlaceholder).toHaveBeenCalledWith(args);
    expect(checkCall).not.toHaveBeenCalled();
    expect(recordSensitiveRead).not.toHaveBeenCalled();
    expect(records).toEqual([expect.objectContaining({ decision: 'deny', rule: 'mcp_guard.outbound-placeholder' })]);
  });

  it('withdraws tools of unadmitted upstreams from tools/list, keeps the rest', async () => {
    setup({ checkCall: async () => ({ allowed: true }), recordSensitiveRead: async () => true, isAdmitted: async (k: string) => k === 'mcp_proxy:up' });
    const res = (await (handlers.get('tools/list') as () => Promise<{ tools: Array<{ name: string }> }>)()).tools.map((t) => t.name);
    expect(res).toContain('up__echo');
    expect(res).not.toContain('down__echo');
    expect(res).toContain('vault__read');
  });

  it('fails closed on tools/list when admission lookup throws', async () => {
    setup({ checkCall: async () => ({ allowed: true }), recordSensitiveRead: async () => true, isAdmitted: async () => { throw new Error('db'); } });
    const res = (await (handlers.get('tools/list') as () => Promise<{ tools: Array<{ name: string }> }>)()).tools.map((t) => t.name);
    expect(res).not.toContain('up__echo');
  });

  it('lists every tool when no guard is configured', async () => {
    setup(undefined);
    const res = (await (handlers.get('tools/list') as () => Promise<{ tools: Array<{ name: string }> }>)()).tools.map((t) => t.name);
    expect(res).toEqual(expect.arrayContaining(['up__echo', 'down__echo', 'vault__read']));
  });

  it('removes spilled artifacts when the revoke lands during the spill', async () => {
    const { mkdtemp, readdir } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = await mkdtemp(join(tmpdir(), 'spill-revoke-'));
    let n = 0;
    setup({
      checkCall: async () => ({ allowed: true }),
      checkResult: pass,
      recordSensitiveRead: vi.fn(),
      isAdmitted: async () => true,
      releaseDenial: async () => ++n < 3 ? null : 'not-admitted', // the check after the spill sees the revoke
    }, [], { dir, max_bytes: 1000, max_total_bytes: 1000 });
    const imageResult: UpstreamCallResult = {
      content: [{ type: 'image', data: Buffer.from('blob').toString('base64'), mimeType: 'image/png' }],
    };
    const { McpProxyDriver } = await import('../../../src/services/upstreams/adapters/mcp/driver.js');
    const callTool = vi.spyOn(McpProxyDriver.prototype, 'callTool').mockImplementation(async () => imageResult);
    try {
      const r = await call('up__echo');
      expect(r.isError).toBe(true);
      expect(r.content[0]!.text).toContain('not-admitted');
      expect(await readdir(dir)).toEqual([]);
    } finally { callTool.mockRestore(); }
  });
});
