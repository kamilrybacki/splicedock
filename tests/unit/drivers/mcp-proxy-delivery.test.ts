import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpProxyDriver } from '../../../src/services/upstreams/adapters/mcp/driver.js';
import { asksForNewSession, callFailure, failureReason } from '../../../src/services/upstreams/adapters/mcp/failure.js';
import type { McpProxyToolConfig } from '../../../src/config/types.js';
import { mcpProxyTool } from '../../helpers/config.js';
import { unusedBroker } from '../../helpers/broker.js';

interface Rpc { id?: number; method: string; params: { name: string; arguments: Record<string, unknown>; protocolVersion?: string } }
type Reply = (res: ServerResponse, rpc: Rpc) => void;

const json = (res: ServerResponse, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
const text = (value: string) => ({ content: [{ type: 'text', text: value }] });
const answer = (value: string): Reply => (res, rpc) => json(res, { jsonrpc: '2.0', id: rpc.id, result: text(value) });
const rpcError = (code: number, message: string): Reply => (res, rpc) => json(res, { jsonrpc: '2.0', id: rpc.id, error: { code, message } });
const status = (code: number, body = 'x'): Reply => res => res.writeHead(code).end(body);
const hangUp: Reply = res => { res.destroy(); };

/** A stateful MCP server over real HTTP that records every `tools/call` it receives. */
class Upstream {
  readonly calls: Array<{ session: string; args: unknown }> = [];
  /** Replies for the next calls, in order; afterwards every call gets `done`. */
  replies: Reply[] = [];
  tools: Array<Record<string, unknown>> = [{ name: 'write', inputSchema: { type: 'object' } }];
  private readonly sessions = new Set<string>();
  private opened = 0;
  private server!: Server;
  port = 0;

  async start(port = 0): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>(resolve => this.server.listen(port, '127.0.0.1', resolve));
    this.port = (this.server.address() as { port: number }).port;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }

  /** What a restart or an expiry does to the sessions. */
  forget(): void { this.sessions.clear(); }
  get openedSessions(): number { return this.opened; }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const rpc = JSON.parse(Buffer.concat(chunks).toString()) as Rpc;
    if (rpc.method === 'initialize') {
      const session = `s${++this.opened}`;
      this.sessions.add(session);
      json(res, { jsonrpc: '2.0', id: rpc.id, result: {
        protocolVersion: rpc.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stub', version: '1' },
      } }, 200, { 'mcp-session-id': session });
      return;
    }
    const session = String(req.headers['mcp-session-id']);
    if (!this.sessions.has(session)) { json(res, { error: { code: 'session_not_found' } }, 404); return; }
    if (rpc.id === undefined) { res.writeHead(202).end(); return; }
    if (rpc.method === 'tools/list') { json(res, { jsonrpc: '2.0', id: rpc.id, result: { tools: this.tools } }); return; }
    this.calls.push({ session, args: rpc.params.arguments });
    (this.replies.shift() ?? answer('done'))(res, rpc);
  }
}

const MAY_HAVE_RUN = /^Upstream 'up' returned no result: .+\. The call may have taken effect/;

describe('one call reaches an MCP upstream once', () => {
  let upstream: Upstream;
  let driver: McpProxyDriver;
  const connect = async (overrides: Partial<McpProxyToolConfig> = {}, guard?: ConstructorParameters<typeof McpProxyDriver>[4]) => {
    driver = new McpProxyDriver(mcpProxyTool({ name: 'up', service_dns: '127.0.0.1', port: upstream.port, refresh_interval_ms: 600_000, ...overrides }), unusedBroker(), undefined, undefined, guard);
    await driver.connect();
  };
  const write = (n: number) => driver.callTool('up__write', { n });

  beforeEach(async () => { upstream = new Upstream(); await upstream.start(); });
  afterEach(async () => { await driver.disconnect(); await upstream.stop(); });

  it.each<[string, Reply]>([
    ['the connection breaks after the request', hangUp],
    ['a proxy answers HTTP 502', status(502)],
    ['a proxy lost the connection behind it', status(503, 'upstream connect error or disconnect/reset before headers. reset reason: connection termination')],
    ['the answer is not readable', status(200, 'not json')],
  ])('does not send it again when %s, and says that it may have run', async (_when, reply) => {
    await connect();
    upstream.replies = [reply];
    await expect(write(1)).rejects.toThrow(MAY_HAVE_RUN);
    expect(upstream.calls).toEqual([{ session: 's1', args: { n: 1 } }]);

    // The next call gets a new session.
    expect((await write(2)).content).toEqual([{ type: 'text', text: 'done' }]);
    expect(upstream.calls.at(-1)).toEqual({ session: 's2', args: { n: 2 } });
  });

  it('sends it again on a new session when the upstream did not take it', async () => {
    await connect();
    upstream.forget();
    expect((await write(1)).content).toEqual([{ type: 'text', text: 'done' }]);
    expect(upstream.calls).toEqual([{ session: 's2', args: { n: 1 } }]);

    upstream.replies = [status(503, 'no healthy upstream')];
    expect((await write(2)).isError).toBeFalsy();
    expect(upstream.calls.slice(1).map(call => call.args)).toEqual([{ n: 2 }, { n: 2 }]);

    // A second refusal ends it.
    upstream.replies = [status(429), status(429)];
    await expect(write(3)).rejects.toThrow();
    expect(upstream.calls.filter(call => JSON.stringify(call.args) === '{"n":3}')).toHaveLength(2);
  });

  it('passes on an error answer and keeps the session', async () => {
    await connect();
    upstream.replies = [rpcError(-32602, 'n must be positive')];
    await expect(write(-1)).rejects.toThrow('n must be positive');
    await write(1);
    expect(upstream.calls.map(call => call.session)).toEqual(['s1', 's1']);
  });

  it('opens a new session for the next call when the answer asks for one', async () => {
    await connect();
    upstream.replies = [rpcError(-32000, 'Server not initialized')];
    await expect(write(1)).rejects.toThrow('not initialized');
    await write(2);
    expect(upstream.calls.map(call => call.session)).toEqual(['s1', 's2']);
  });

  it('does not repeat a call whose result breaks the output schema', async () => {
    upstream.tools = [{ name: 'write', inputSchema: { type: 'object' }, outputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }];
    await connect();
    await expect(write(1)).rejects.toThrow('output schema');
    expect(upstream.calls).toHaveLength(1);
  });

  it('repeats it after any failure when the operator configured `retry`', async () => {
    await connect({ retry: { max_attempts: 3, backoff_ms: 100 } });
    upstream.replies = [hangUp, rpcError(-32603, 'busy')];
    expect((await write(1)).isError).toBeFalsy();
    expect(upstream.calls.map(call => call.session)).toEqual(['s1', 's2', 's2']);

    // An attempt that may have run is still reported when a later one never arrived.
    upstream.replies = [hangUp, status(503), status(503), status(503)];
    await expect(write(2)).rejects.toThrow(MAY_HAVE_RUN);
  });

  it('lets running calls finish when another call needs a new session', async () => {
    await connect();
    let finish = (): void => undefined;
    upstream.replies = [(res, rpc) => { finish = () => answer('slow')(res, rpc); }, hangUp];
    const slow = write(1);
    await vi.waitFor(() => expect(upstream.calls).toHaveLength(1));
    await expect(write(2)).rejects.toThrow(MAY_HAVE_RUN);
    expect((await write(3)).content).toEqual([{ type: 'text', text: 'done' }]);
    finish();
    expect((await slow).content).toEqual([{ type: 'text', text: 'slow' }]);
    expect(upstream.calls.map(call => [call.session, call.args])).toEqual([['s1', { n: 1 }], ['s1', { n: 2 }], ['s2', { n: 3 }]]);
  });

  it('works again after the upstream was down', async () => {
    await connect();
    const { port } = upstream;
    await upstream.stop();
    await write(1).catch(() => undefined); // Notices that the open connection is gone.
    expect((await write(2)).content).toEqual([{ type: 'text', text: "Proxy 'up' is not connected" }]);
    upstream.forget();
    await upstream.start(port);
    expect((await write(3)).isError).toBeFalsy();
    expect(upstream.calls.map(call => call.args)).toEqual([{ n: 3 }]);
  });

  it('sends nothing after a reconnect on demand that the guard holds', async () => {
    const admit = vi.fn().mockResolvedValueOnce({ admitted: true }).mockResolvedValue({ admitted: false });
    await connect({}, { admit });
    upstream.replies = [hangUp];
    await expect(write(1)).rejects.toThrow(MAY_HAVE_RUN);
    const held = await write(2);
    expect(held.isError).toBe(true);
    expect(upstream.calls.map(call => call.args)).toEqual([{ n: 1 }]);
  });

  it('gives a reviewed Code Mode call one request, and the next run a new session', async () => {
    await connect();
    const reviewed = (n: number) => driver.callReviewedTool('up__write', { n }, async (_operation, invoke) => await invoke() as never, new AbortController().signal);
    upstream.forget();
    await expect(reviewed(1)).rejects.toThrow();
    expect(upstream.calls).toEqual([]);
    expect((await reviewed(2)).content).toEqual([{ type: 'text', text: 'done' }]);
    expect(upstream.calls).toEqual([{ session: 's2', args: { n: 2 } }]);
    upstream.replies = [hangUp];
    await expect(reviewed(3)).rejects.toThrow(MAY_HAVE_RUN);
  });
});

describe('MCP upstreams over SSE', () => {
  it('sends a call again only when the stream was gone', async () => {
    const calls: unknown[] = [];
    const refused = [503, 'No active SSE connection'] as const;
    const refusals: Array<readonly [number, string]> = [];
    let stream: ServerResponse | undefined;
    const server = createServer(async (req, res) => {
      if (req.method === 'GET') {
        stream = res;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('event: endpoint\ndata: /message\n\n');
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const rpc = JSON.parse(Buffer.concat(chunks).toString()) as Rpc;
      if (rpc.method === 'tools/call') {
        const refusal = refusals.shift();
        if (refusal) { res.writeHead(refusal[0]).end(refusal[1]); return; }
        calls.push(rpc.params.arguments);
      }
      res.writeHead(202).end();
      if (rpc.id === undefined) return;
      const result = rpc.method === 'initialize'
        ? { protocolVersion: rpc.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stub', version: '1' } }
        : rpc.method === 'tools/list' ? { tools: [{ name: 'write', inputSchema: { type: 'object' } }] } : text('done');
      stream?.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result })}\n\n`);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const driver = new McpProxyDriver(mcpProxyTool({ name: 'up', service_dns: '127.0.0.1', port, transport: 'sse', refresh_interval_ms: 600_000 }), unusedBroker());
    try {
      await driver.connect();
      refusals.push(refused);
      expect((await driver.callTool('up__write', { n: 1 })).content).toEqual([{ type: 'text', text: 'done' }]);
      refusals.push([502, 'bad gateway']);
      await expect(driver.callTool('up__write', { n: 2 })).rejects.toThrow(MAY_HAVE_RUN);
      expect((await driver.callTool('up__write', { n: 3 })).isError).toBeFalsy();
      expect(calls).toEqual([{ n: 1 }, { n: 3 }]);
    } finally {
      await driver.disconnect();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

describe('what a failed call says about the call', () => {
  const lost = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code }) });
  it.each([
    ['HTTP 404', new StreamableHTTPError(404, 'session_not_found'), 'not_run'],
    ['a redirect', new StreamableHTTPError(307, 'moved'), 'not_run'],
    ['HTTP 503', new StreamableHTTPError(503, 'overloaded'), 'not_run'],
    ['HTTP 503 from Envoy, not connected', new StreamableHTTPError(503, 'upstream connect error or disconnect/reset before headers. retried and the latest reset reason: remote connection failure'), 'not_run'],
    ['HTTP 503 from Envoy, connection lost', new StreamableHTTPError(503, 'upstream connect error or disconnect/reset before headers. reset reason: connection termination'), 'unknown'],
    ['HTTP 500', new StreamableHTTPError(500, 'x'), 'unknown'],
    ['HTTP 504', new StreamableHTTPError(504, 'x'), 'unknown'],
    ['HTTP 404 over SSE', new Error('Error POSTing to endpoint (HTTP 404): x'), 'not_run'],
    ['HTTP 502 over SSE', new Error('Error POSTing to endpoint (HTTP 502): x'), 'unknown'],
    ['an odd content type', new StreamableHTTPError(-1, 'Unexpected content type: text/html'), 'unknown'],
    ['a refused connection', lost('ECONNREFUSED'), 'not_run'],
    ['an expired certificate', lost('CERT_HAS_EXPIRED'), 'not_run'],
    ['a name that does not resolve', lost('ENOTFOUND'), 'not_run'],
    ['a connection closed after the request', lost('UND_ERR_SOCKET'), 'unknown'],
    ['a timeout', new McpError(ErrorCode.RequestTimeout, 'Request timed out'), 'unknown'],
    ['a cancelled call', new McpError(ErrorCode.RequestTimeout, 'TimeoutError: The operation was aborted due to timeout'), 'unknown'],
    ['a closed session', new McpError(ErrorCode.ConnectionClosed, 'Connection closed'), 'unknown'],
    ['an error answer', new McpError(-32602, 'n must be positive'), 'answered'],
    ['an error answer about a timeout', new McpError(-32603, 'Request timed out'), 'answered'],
    ['an answer with the code of a timeout', new McpError(-32001, 'Session not found'), 'answered'],
    ['something that is no error', 'x', 'unknown'],
  ] as const)('%s: %s', (_what, error, expected) => {
    expect(callFailure(error)).toBe(expected);
  });

  it('knows which answers ask for a new session', () => {
    for (const message of ['Session not found', 'session_not_found', 'Invalid session ID', 'Bad Request: Server not initialized', 'Session has expired']) {
      expect(asksForNewSession(new McpError(-32000, message)), message).toBe(true);
    }
    expect(asksForNewSession(new McpError(-32602, 'n must be positive'))).toBe(false);
  });

  it('names the reason without upstream text or addresses', () => {
    expect(failureReason(new McpError(ErrorCode.RequestTimeout, 'Request timed out'))).toBe('it did not answer in time');
    expect(failureReason(new StreamableHTTPError(502, 'secret'))).toBe('it answered HTTP 502');
    expect(failureReason(lost('UND_ERR_SOCKET'))).toBe('the connection was lost or the answer was not readable');
  });
});
