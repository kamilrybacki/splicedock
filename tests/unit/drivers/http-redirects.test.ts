import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callHttpTool } from '../../../src/services/tools/adapters/http/driver.js';
import { fetchFollowing } from '../../../src/services/tools/adapters/http/redirects.js';
import type { HttpToolConfig } from '../../../src/config/types.js';
import { unusedBroker } from '../../helpers/broker.js';

interface Seen { server: string; method: string | undefined; url: string | undefined; body: string; headers: Record<string, unknown> }

const CREDENTIALS = { 'X-Api-Key': 'the-key', Authorization: 'Bearer the-token', cookie: 'session=1' };
const SENT = ['x-api-key', 'authorization', 'cookie', 'content-type', 'x-tenant'];

let seen: Seen[];
let target: { status: number; location: string };
let servers: Server[];

const origin = (server: Server): string => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

async function listen(name: string): Promise<Server> {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const headers = Object.fromEntries(SENT.filter((header) => req.headers[header] !== undefined).map((header) => [header, req.headers[header]]));
      seen.push({ server: name, method: req.method, url: req.url, body, headers });
      if (req.url === '/start') res.writeHead(target.status, target.location ? { location: target.location } : {}).end();
      else if (req.url === '/hang-up') req.socket.destroy();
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
  headers: { ...CREDENTIALS, 'Content-Type': 'application/json', 'X-Tenant': 'acme' }, signal: AbortSignal.timeout(5_000),
});

describe('redirects of an API', () => {
  it.each([301, 302, 303, 307, 308].flatMap((status) => ['GET', 'POST', 'PUT', 'DELETE'].flatMap((method) => [[status, method, 'the same'], [status, method, 'another']] as const)))(
    'follows a %i after %s to %s server as fetch does', async (status, method, where) => {
      target = { status, location: where === 'the same' ? '/landing' : `${origin(servers[1]!)}/landing` };
      const url = `${origin(servers[0]!)}/start`;
      await (await fetch(url, request(method))).text();
      const expected = seen.splice(0);
      expect(expected).toHaveLength(2);
      await (await fetchFollowing(url, request(method))).text();
      expect(seen).toEqual(expected);
    });

  it.each([
    ['/plik/zażółć gęślą', '/plik/za%C5%BC%C3%B3%C5%82%C4%87%20g%C4%99%C5%9Bl%C4%85'],
    ['/plik/%C5%BC?q=ż', '/plik/%C5%BC?q=%C5%BC'],
  ])('finds the address %s as fetch does', async (location, url) => {
    target = { status: 302, location: Buffer.from(location, 'utf8').toString('latin1') };
    await (await fetch(`${origin(servers[0]!)}/start`)).text();
    await (await fetchFollowing(`${origin(servers[0]!)}/start`, request('GET'))).text();
    expect(seen.map((request) => request.url)).toEqual(['/start', url, '/start', url]);
  });

  it.each([
    [{ type: 'header', name: 'X-Api-Key', value: { from: 'env:TEST_REDIRECT_KEY' } }, 'x-api-key', 'the-key'],
    [{ type: 'bearer', token: { from: 'env:TEST_REDIRECT_KEY' } }, 'authorization', 'Bearer the-key'],
  ] as const)('keeps the credential on the same server and takes it out for another one (%j)', async (auth, header, value) => {
    vi.stubEnv('TEST_REDIRECT_KEY', 'the-key');
    const config: HttpToolConfig = { type: 'http', name: 'x', namespace: 't', description: 'x', method: 'GET', url: `${origin(servers[0]!)}/start`, params: [], auth };
    target = { status: 302, location: '/landing' };
    expect((await callHttpTool(config, {}, unusedBroker())).content[0]!.text).toBe('done');
    target = { status: 302, location: `${origin(servers[1]!)}/landing` };
    expect((await callHttpTool(config, {}, unusedBroker())).content[0]!.text).toBe('done');
    expect(seen.map(({ server, headers }) => [server, headers[header]])).toEqual([['api', value], ['api', value], ['api', value], ['other', undefined]]);
  });

  /** Answers every request with a redirect to the next address, then with 200. */
  const stubHops = (...locations: string[]) => {
    const fetch = vi.fn(async (_url: string, _init: { headers: Record<string, string> }) => {
      const location = locations.shift();
      return location === undefined ? new Response('done') : new Response(null, { status: 302, headers: { location } });
    });
    vi.stubGlobal('fetch', fetch);
    return () => fetch.mock.calls.map(([url, { headers }]) => [url, Object.keys(CREDENTIALS).filter((name) => name in headers).length]);
  };

  it.each([
    ['http://api.example/a', 'https://api.example/a', 3],
    ['https://api.example/a', 'http://api.example/a', 0],
    ['http://api.example/a', 'https://api.example:8443/a', 0],
    ['https://api.example/a', 'https://api.example.evil.example/a', 0],
  ])('from %s to %s: %i credentials sent', async (from, to, sent) => {
    const calls = stubHops(to);
    await fetchFollowing(from, request('GET'), 'x-api-KEY');
    expect(calls()).toEqual([[from, 3], [to, sent]]);
  });

  it('does not take the key back when a redirect returns', async () => {
    const calls = stubHops('https://other.example/b', 'https://api.example/c');
    await fetchFollowing('https://api.example/a', request('GET'), 'X-Api-Key');
    expect(calls().map(([, credentials]) => credentials)).toEqual([3, 0, 0]);
  });

  it('returns a redirect without an address and stops an endless one', async () => {
    target = { status: 304, location: '' };
    expect((await fetchFollowing(`${origin(servers[0]!)}/start`, request('GET'))).status).toBe(304);
    const calls = stubHops(...Array.from({ length: 30 }, () => '/again'));
    await expect(fetchFollowing('https://api.example/a', request('GET'))).rejects.toThrow('it redirected more than 20 times');
    expect(calls()).toHaveLength(21);
  });

  it.each([
    ['http://127.0.0.1:1/x', 'it redirected to an address that cannot be reached (bad port)'],
    ['ftp://127.0.0.1/x', 'it redirected to an invalid address'],
    ['data:text/plain,done', 'it redirected to an invalid address'],
    ['http://user:pass@127.0.0.1/x', 'it redirected to an invalid address'],
    ['http://[bad', 'it redirected to an invalid address'],
    ['/hang-up', 'it redirected, and the connection was lost (UND_ERR_SOCKET)'],
  ])('says that a call may have run when the redirect to %s fails', async (location, reason) => {
    target = { status: 307, location };
    const config: HttpToolConfig = { type: 'http', name: 'x', namespace: 't', description: 'x', method: 'POST', url: `${origin(servers[0]!)}/start`, params: [], auth: { type: 'none' } };
    await expect(callHttpTool(config, {}, unusedBroker())).rejects.toThrow(
      `The API returned no result: ${reason}. The call may have taken effect, so check the state there before you send it again.`);
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/start' });
  });
});
