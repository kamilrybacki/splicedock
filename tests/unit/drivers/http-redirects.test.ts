import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callHttpTool } from '../../../src/services/tools/adapters/http/driver.js';
import { fetchWithKey } from '../../../src/services/tools/adapters/http/redirects.js';
import type { HttpToolConfig } from '../../../src/config/types.js';
import { unusedBroker } from '../../helpers/broker.js';

interface Seen { server: string; method: string | undefined; url: string | undefined; body: string; key: unknown }

let seen: Seen[];
let target: { status: number; location: string };
let servers: Server[];

const origin = (server: Server): string => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

async function listen(name: string): Promise<Server> {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seen.push({ server: name, method: req.method, url: req.url, body, key: req.headers['x-api-key'] });
      if (req.url === '/start') res.writeHead(target.status, target.location ? { location: target.location } : {}).end();
      else res.end('done');
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return server;
}

beforeEach(async () => { seen = []; servers = [await listen('api'), await listen('other')]; });
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await Promise.all(servers.map((server) => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); })));
});

const request = (method: string) => ({
  method, body: method === 'POST' || method === 'PUT' ? '{"a":1}' : undefined,
  headers: { 'X-Api-Key': 'the-key' }, signal: AbortSignal.timeout(5_000),
});

describe('redirects of an API that takes a key in a header', () => {
  it.each([301, 302, 303, 307, 308].flatMap((status) => ['GET', 'POST', 'PUT', 'DELETE'].map((method) => [status, method] as const)))(
    'follows a %i after %s as fetch does', async (status, method) => {
      target = { status, location: '/landing' };
      const url = `${origin(servers[0]!)}/start`;
      await (await fetch(url, request(method))).text();
      const expected = seen.splice(0);
      expect(expected).toHaveLength(2);
      await (await fetchWithKey(url, request(method), 'X-Api-Key')).text();
      expect(seen).toEqual(expected);
    });

  it('keeps the key on the same server and takes it out for another one', async () => {
    vi.stubEnv('TEST_REDIRECT_KEY', 'the-key');
    const config: HttpToolConfig = {
      type: 'http', name: 'x', namespace: 't', description: 'x', method: 'GET', url: `${origin(servers[0]!)}/start`, params: [],
      auth: { type: 'header', name: 'X-Api-Key', value: { from: 'env:TEST_REDIRECT_KEY' } },
    };
    target = { status: 302, location: '/landing' };
    expect((await callHttpTool(config, {}, unusedBroker())).content[0]!.text).toBe('done');
    target = { status: 302, location: `${origin(servers[1]!)}/landing` };
    expect((await callHttpTool(config, {}, unusedBroker())).content[0]!.text).toBe('done');
    expect(seen.map(({ server, key }) => [server, key])).toEqual([['api', 'the-key'], ['api', 'the-key'], ['api', 'the-key'], ['other', undefined]]);
  });

  /** Answers every request with a redirect to the next address, then with 200. */
  const stubHops = (...locations: string[]) => {
    const fetch = vi.fn(async (_url: string, _init: { headers: Record<string, string> }) => {
      const location = locations.shift();
      return location === undefined ? new Response('done') : new Response(null, { status: 302, headers: { location } });
    });
    vi.stubGlobal('fetch', fetch);
    return () => fetch.mock.calls.map(([url, init]) => [url, 'X-Api-Key' in init.headers]);
  };

  it.each([
    ['http://api.example/a', 'https://api.example/a', true],
    ['https://api.example/a', 'http://api.example/a', false],
    ['http://api.example/a', 'https://api.example:8443/a', false],
    ['https://api.example/a', 'https://api.example.evil.example/a', false],
  ])('from %s to %s: key sent %s', async (from, to, sent) => {
    const calls = stubHops(to);
    await fetchWithKey(from, request('GET'), 'X-Api-Key');
    expect(calls()).toEqual([[from, true], [to, sent]]);
  });

  it('does not take the key back when a redirect returns', async () => {
    const calls = stubHops('https://other.example/b', 'https://api.example/c');
    await fetchWithKey('https://api.example/a', request('GET'), 'X-Api-Key');
    expect(calls().map(([, key]) => key)).toEqual([true, false, false]);
  });

  it('returns a redirect without an address and stops an endless one', async () => {
    target = { status: 304, location: '' };
    expect((await fetchWithKey(`${origin(servers[0]!)}/start`, request('GET'), 'X-Api-Key')).status).toBe(304);
    const calls = stubHops(...Array.from({ length: 30 }, () => '/again'));
    await expect(fetchWithKey('https://api.example/a', request('GET'), 'X-Api-Key')).rejects.toThrow('redirected more than 20 times');
    expect(calls()).toHaveLength(21);
  });
});
