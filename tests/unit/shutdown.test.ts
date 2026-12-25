import { createServer, get, type Server } from 'node:http';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLogSink } from '../../src/common/logger.js';
import { closeAdminServer, drainTimeoutMs, registerShutdown } from '../../src/shutdown.js';

describe('drainTimeoutMs', () => {
  it('falls back to 25 seconds when the variable is unset', () => {
    expect(drainTimeoutMs({})).toBe(25_000);
  });

  it.each([
    ['0', 0],
    ['1500', 1500],
    ['2.5', 2.5],
  ])('honours a valid value %s', (raw, expected) => {
    expect(drainTimeoutMs({ SPLICEDOCK_DRAIN_TIMEOUT_MS: raw })).toBe(expected);
  });

  it.each([[''], ['   ']])('treats an empty value %j as unset and uses the default', raw => {
    expect(drainTimeoutMs({ SPLICEDOCK_DRAIN_TIMEOUT_MS: raw })).toBe(25_000);
  });

  it.each([['abc'], ['-1'], ['Infinity'], ['NaN']])('rejects %s and uses the default', raw => {
    expect(drainTimeoutMs({ SPLICEDOCK_DRAIN_TIMEOUT_MS: raw })).toBe(25_000);
  });
});

describe('closeAdminServer', () => {
  async function admin(answer: Promise<string>) {
    const app = Fastify();
    const started = new Promise<void>(resolve => { app.get('/', () => { resolve(); return answer; }); });
    const request = fetch(await app.listen({ port: 0, host: '127.0.0.1' })).then(res => res.text(), () => 'cut off');
    await started;
    return { app, request };
  }

  it('lets a request finish', async () => {
    const { app, request } = await admin(new Promise(resolve => { setTimeout(resolve, 20, 'done'); }));
    expect(await closeAdminServer(app)).toBe('drained');
    expect(await request).toBe('done');
  });

  it('does not wait for one that takes too long', async () => {
    const { app, request } = await admin(new Promise(() => {}));
    expect(await closeAdminServer(app, 50)).toBe('forced');
    expect(await request).toBe('cut off');
  });

  it('goes on when closing fails', async () => {
    const server = { closeIdleConnections: () => {}, closeAllConnections: () => {} };
    expect(await closeAdminServer({ server, close: async () => { throw new Error('closed before'); } })).toBe('drained');
  });
});

type Handler = () => void;

describe('registerShutdown', () => {
  let handlers: Map<string, Handler>;
  let exits: (number | undefined)[];
  let exited: Promise<void>;
  let logs: { level: string; message: string; [key: string]: unknown }[];
  let server: Server;

  beforeEach(async () => {
    handlers = new Map();
    exits = [];
    logs = [];
    setLogSink(line => logs.push(JSON.parse(line)));
    let signalExit: () => void = () => {};
    exited = new Promise<void>(resolve => { signalExit = resolve; });
    // Replace only the two members shutdown touches; everything else is the real process.
    const fakeProcess = Object.create(process, {
      on: { value: (signal: string, handler: Handler) => { handlers.set(signal, handler); return fakeProcess; } },
      exit: { value: (code?: number) => { exits.push(code); signalExit(); } },
    });
    vi.stubGlobal('process', fakeProcess);
    server = createServer((_req, res) => res.end('ok'));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    setLogSink(() => {});
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const fire = (signal: string) => {
    const handler = handlers.get(signal);
    if (!handler) throw new Error(`no handler registered for ${signal}`);
    handler();
  };

  it('listens for SIGTERM and SIGINT only, and does nothing until one arrives', () => {
    registerShutdown({ mcpServer: server, drainTimeoutMs: 100, stops: [] });
    expect([...handlers.keys()].sort()).toEqual(['SIGINT', 'SIGTERM']);
    expect(server.listening).toBe(true);
    expect(exits).toEqual([]);
  });

  it.each([['SIGTERM'], ['SIGINT']])('on %s stops the MCP server, runs the stops in order, then exits 0', async signal => {
    const order: string[] = [];
    registerShutdown({
      mcpServer: server,
      drainTimeoutMs: 1000,
      stops: [
        () => { order.push(`admin(listening=${String(server.listening)})`); },
        async () => { await Promise.resolve(); order.push('background'); },
        () => { order.push('store'); return 'ignored return value'; },
      ],
    });
    fire(signal);
    await exited;
    expect(order).toEqual(['admin(listening=false)', 'background', 'store']);
    expect(exits).toEqual([0]);
    expect(logs.map(l => l['message'])).toEqual(['shutting down', 'mcp server drained']);
    expect(logs[0]).toMatchObject({ signal });
    expect(logs[1]).toMatchObject({ result: 'drained' });
  });

  it('waits for each async stop to finish before starting the next', async () => {
    const order: string[] = [];
    registerShutdown({
      mcpServer: server,
      drainTimeoutMs: 1000,
      stops: [
        async () => { order.push('a:start'); await new Promise(r => setTimeout(r, 15)); order.push('a:end'); },
        async () => { order.push('b:start'); order.push('b:end'); },
      ],
    });
    fire('SIGTERM');
    await exited;
    expect(order).toEqual(['a:start', 'a:end', 'b:start', 'b:end']);
  });

  it('is idempotent: repeated and mixed signals run the teardown once', async () => {
    let runs = 0;
    registerShutdown({ mcpServer: server, drainTimeoutMs: 1000, stops: [() => { runs += 1; }] });
    fire('SIGTERM');
    fire('SIGTERM');
    fire('SIGINT');
    await exited;
    await new Promise(r => setTimeout(r, 20));
    expect(runs).toBe(1);
    expect(exits).toEqual([0]);
    expect(logs.filter(l => l['message'] === 'shutting down')).toHaveLength(1);
  });

  it('logs a failing stop, still runs the stops after it and exits 0', async () => {
    const order: string[] = [];
    registerShutdown({
      mcpServer: server,
      drainTimeoutMs: 1000,
      stops: [
        () => { order.push('first'); },
        () => { throw new Error('admin close failed'); },
        () => { order.push('store'); },
      ],
    });
    fire('SIGTERM');
    await exited;
    expect(order).toEqual(['first', 'store']);
    expect(exits).toEqual([0]);
    expect(logs.find(l => l['message'] === 'shutdown stop failed')).toMatchObject({ level: 'error', error: 'admin close failed' });
  });

  it('logs a rejected async stop the same way', async () => {
    registerShutdown({ mcpServer: server, drainTimeoutMs: 1000, stops: [async () => { throw new Error('store busy'); }] });
    fire('SIGINT');
    await exited;
    expect(logs.find(l => l['message'] === 'shutdown stop failed')).toMatchObject({ error: 'store busy' });
    expect(exits).toEqual([0]);
  });

  it('stringifies a non-Error failure', async () => {
    registerShutdown({
      mcpServer: server,
      drainTimeoutMs: 1000,
      stops: [() => Promise.reject('plain string failure')],
    });
    fire('SIGTERM');
    await exited;
    expect(logs.find(l => l['message'] === 'shutdown stop failed')).toMatchObject({ error: 'plain string failure' });
  });

  it('force-closes a request that outlives the drain timeout, then still runs the stops', async () => {
    const hanging = createServer(() => { /* never answers */ });
    await new Promise<void>(resolve => hanging.listen(0, '127.0.0.1', resolve));
    const address = hanging.address();
    if (address === null || typeof address === 'string') throw new Error('expected a TCP address');
    const request = get({ host: '127.0.0.1', port: address.port });
    request.on('error', () => { /* the forced close resets the socket */ });
    await new Promise<void>(resolve => request.on('socket', () => resolve()));
    await vi.waitFor(() => expect(hanging.listening).toBe(true));
    // Give the server a moment to accept the connection so it counts as in flight.
    await new Promise(r => setTimeout(r, 30));

    let storeClosed = false;
    registerShutdown({ mcpServer: hanging, drainTimeoutMs: 20, stops: [() => { storeClosed = true; }] });
    fire('SIGTERM');
    await exited;
    expect(logs.find(l => l['message'] === 'mcp server drained')).toMatchObject({ result: 'forced' });
    expect(storeClosed).toBe(true);
    expect(exits).toEqual([0]);
    request.destroy();
  });
});
