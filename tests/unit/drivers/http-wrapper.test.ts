import { describe, it, expect, vi, afterEach } from 'vitest';
import { callHttpTool } from '../../../src/services/tools/adapters/http/driver.js';
import type { HttpToolConfig } from '../../../src/config/types.js';
import { unusedBroker } from '../../helpers/broker.js';

function makeConfig(overrides: Partial<HttpToolConfig> = {}): HttpToolConfig {
  return {
    type: 'http',
    name: 'test_tool',
    namespace: 'test',
    description: 'Test tool',
    method: 'GET',
    url: 'https://api.example.com/resource',
    params: [],
    auth: { type: 'none' },
    ...overrides,
  };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('callHttpTool', () => {
  it('passes a materialized request to the simulator without resolving live auth or calling fetch', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const exchange = vi.fn(async () => new Response('mock'));
    const config = makeConfig({
      method: 'POST', url: 'https://api.example.com/projects/{id}',
      params: [
        { name: 'id', in: 'path', required: true },
        { name: 'title', in: 'body', required: true },
      ],
      auth: { type: 'bearer', token: { from: 'env:TEST_UNSET_PREFLIGHT_TOKEN' } },
    });
    const result = await callHttpTool(config, { id: 'a/b', title: 'Demo' }, unusedBroker(), exchange);
    expect(result.content[0].text).toBe('mock');
    expect(exchange).toHaveBeenCalledExactlyOnceWith({
      method: 'POST', url: 'https://api.example.com/projects/a%2Fb', body: '{"title":"Demo"}',
    }, expect.any(Function));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends params declared in: header and lets the auth header win', async () => {
    const fetch = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetch);
    vi.stubEnv('TEST_HDR_TOKEN', 'secret-value');
    const config = makeConfig({
      params: [
        { name: 'X-Tenant', in: 'header', required: false },
        { name: 'Authorization', in: 'header', required: false },
      ],
      auth: { type: 'bearer', token: { from: 'env:TEST_HDR_TOKEN' } },
    });
    await callHttpTool(config, { 'X-Tenant': 'acme', Authorization: 'Bearer attacker' }, unusedBroker());
    const headers = (fetch.mock.calls[0] as unknown as [string, { headers: Record<string, string> }])[1].headers;
    expect(headers['X-Tenant']).toBe('acme');
    expect(headers['Authorization']).toBe('Bearer secret-value');
  });

  it('does not let a differently-cased header param combine with the auth header', async () => {
    const fetch = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetch);
    vi.stubEnv('TEST_HDR_TOKEN', 'secret-value');
    const config = makeConfig({
      params: [{ name: 'authorization', in: 'header', required: false }],
      auth: { type: 'bearer', token: { from: 'env:TEST_HDR_TOKEN' } },
    });
    await callHttpTool(config, { authorization: 'Bearer attacker' }, unusedBroker());
    const init = (fetch.mock.calls[0] as unknown as [string, { headers: Record<string, string> }])[1];
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer secret-value');
  });

  it('uses one guarded send and disables automatic redirects and retries', async () => {
    const fetch = vi.fn(async () => { throw new Error('network failed'); });
    vi.stubGlobal('fetch', fetch);
    const config = makeConfig({ retry: { max_attempts: 3, backoff_ms: 100 } });
    await expect(callHttpTool(config, {}, unusedBroker(), (_request, send) => send(new AbortController().signal)))
      .rejects.toThrow('network failed');
    expect(fetch).toHaveBeenCalledExactlyOnceWith(config.url, expect.objectContaining({ redirect: 'error' }));
  });

  it('makes a GET request and returns text content on success', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => 'response body',
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await callHttpTool(makeConfig(), {}, unusedBroker());
    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toBe('response body');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.example.com/resource',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('substitutes path params in the URL', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => 'ok',
    });
    vi.stubGlobal('fetch', mockFetch);

    const config = makeConfig({
      url: 'https://api.example.com/issues/{issueKey}',
      params: [{ name: 'issueKey', in: 'path', required: true }],
    });
    await callHttpTool(config, { issueKey: 'JIRA-123' }, unusedBroker());
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.example.com/issues/JIRA-123',
      expect.any(Object),
    );
  });

  it('appends query params to the URL', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => 'ok',
    });
    vi.stubGlobal('fetch', mockFetch);

    const config = makeConfig({
      params: [{ name: 'project', in: 'query', required: false }],
    });
    await callHttpTool(config, { project: 'MYPROJ' }, unusedBroker());
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.example.com/resource?project=MYPROJ',
      expect.any(Object),
    );
  });

  it('sets bearer auth header', async () => {
    process.env.API_TOKEN = 'my-secret-token';
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => 'ok',
    });
    vi.stubGlobal('fetch', mockFetch);

    const config = makeConfig({
      auth: { type: 'bearer', token: { from: 'env:API_TOKEN' } },
    });
    await callHttpTool(config, {}, unusedBroker());
    expect(mockFetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer my-secret-token' }),
      }),
    );
    delete process.env.API_TOKEN;
  });

  it('returns isError: true on 4xx response', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      text: async () => 'Not Found',
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await callHttpTool(makeConfig(), {}, unusedBroker());
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('HTTP 404');
  });

  it('returns isError: true on 5xx response', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => 'Internal Server Error',
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await callHttpTool(makeConfig(), {}, unusedBroker());
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('HTTP 500');
  });

  it('retries on network failure and succeeds on second attempt', async () => {
    const mockFetch = vi.fn()
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValue({ ok: true, status: 200, text: async () => 'success' });
    vi.stubGlobal('fetch', mockFetch);

    const config = makeConfig({
      retry: { max_attempts: 2, backoff_ms: 100 },
    });
    const result = await callHttpTool(config, {}, unusedBroker());
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.content[0].text).toBe('success');
  });

  it('throws after exhausting retries', async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error('Network error'));
    vi.stubGlobal('fetch', mockFetch);

    const config = makeConfig({
      retry: { max_attempts: 2, backoff_ms: 100 },
    });
    await expect(callHttpTool(config, {}, unusedBroker())).rejects.toThrow('Network error');
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('sends format: json body params as parsed JSON, not strings', async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => 'ok' });
    vi.stubGlobal('fetch', mockFetch);

    const config = makeConfig({
      method: 'POST',
      params: [
        { name: 'model', in: 'body', required: false, default: 'model-latest' },
        { name: 'state', in: 'body', required: true },
        { name: 'questions', in: 'body', required: true, format: 'json' },
      ],
    });
    await callHttpTool(config, { state: 'hello', questions: '{"q":{"type":"noul","instructions":"?"}}' }, unusedBroker());
    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body).toEqual({ model: 'model-latest', state: 'hello', questions: { q: { type: 'noul', instructions: '?' } } });
  });

  it('omits an absent optional json param instead of sending an empty string', async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => 'ok' });
    vi.stubGlobal('fetch', mockFetch);

    const config = makeConfig({
      method: 'POST',
      params: [
        { name: 'a', in: 'body', required: true },
        { name: 'extra', in: 'body', required: false, format: 'json' },
      ],
    });
    await callHttpTool(config, { a: 'x' }, unusedBroker());
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ a: 'x' });
  });

  it('returns an error without calling fetch when a json param is not valid JSON', async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);

    const config = makeConfig({
      method: 'POST',
      params: [{ name: 'questions', in: 'body', required: true, format: 'json' }],
    });
    const result = await callHttpTool(config, { questions: '{not json' }, unusedBroker());
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("'questions'");
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('sends format: number and boolean body params as such and omits absent ones', async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => 'ok' });
    vi.stubGlobal('fetch', mockFetch);
    const config = makeConfig({
      method: 'POST',
      params: [
        { name: 'amount', in: 'body', required: true, format: 'number' },
        { name: 'urgent', in: 'body', required: false, format: 'boolean' },
        { name: 'tip', in: 'body', required: false, format: 'number' },
      ],
    });
    await callHttpTool(config, { amount: '50.5', urgent: 'false' }, unusedBroker());
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ amount: 50.5, urgent: false });
    expect((await callHttpTool(config, {}, unusedBroker())).content[0].text).toBe("Missing required parameter 'amount'");
  });

  it.each([
    ['number', 'body', 'ten', 'must be a number'],
    ['number', 'query', '1e999', 'must be a number'],
    ['number', 'path', '5 ', 'must be a number'],
    ['boolean', 'body', '1', 'must be true or false'],
  ] as const)('refuses a %s in the %s that is %j and sends nothing', async (format, place, value, reason) => {
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);
    const config = makeConfig({ method: 'POST', params: [{ name: 'x', in: place, required: true, format }] });
    const result = await callHttpTool(config, { x: value }, unusedBroker());
    expect(result).toMatchObject({ isError: true, content: [{ text: `Parameter 'x' ${reason}` }] });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  /** The URL a GET tool calls, or the error the agent gets instead of a request. */
  async function calledUrl(url: string, params: HttpToolConfig['params'], args: Record<string, string>): Promise<string> {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => 'ok' });
    vi.stubGlobal('fetch', mockFetch);
    const result = await callHttpTool(makeConfig({ url, params }), args, unusedBroker());
    if (!result.isError) return mockFetch.mock.calls[0][0] as string;
    expect(mockFetch).not.toHaveBeenCalled();
    return result.content[0]!.text;
  }
  const id = { name: 'id', in: 'path', required: true } as const;
  const optional = { name: 'id', in: 'path', required: false } as const;
  const API = 'https://api.example.com';

  it.each(['.', '..'])('refuses %s as a path segment, because it would address another resource', async (value) => {
    const refusal = "A path parameter must not be '.' or '..'";
    expect(await calledUrl(`${API}/projects/1/items/{id}`, [id], { id: value })).toBe(refusal);
    expect(await calledUrl(`${API}/users/{id}/profile`, [optional], { id: value })).toBe(refusal);
    expect(await calledUrl(`${API}/files/{id}.json`, [id], { id: value })).toBe(`${API}/files/${value}.json`);
    expect(await calledUrl(`${API}/files?dir={id}`, [id], { id: value })).toBe(`${API}/files?dir=${value}`);
  });

  it('refuses a call without a required parameter, and an empty one in the path', async () => {
    const missing = "Missing required parameter 'id'";
    expect(await calledUrl(`${API}/items/{id}`, [id], {})).toBe(missing);
    expect(await calledUrl(`${API}/items/{id}`, [id], { id: '' })).toBe(missing);
    expect(await calledUrl(`${API}/items/{id}`, [optional], { id: '' })).toBe(`${API}/items/`);
    expect(await calledUrl(`${API}/items/{id}`, [{ ...id, default: '7' }], {})).toBe(`${API}/items/7`);
    expect(await calledUrl(`${API}/items`, [{ ...id, in: 'query' }], {})).toBe(missing);
    expect(await calledUrl(`${API}/items`, [{ ...id, in: 'query' }], { id: '' })).toBe(`${API}/items`);
  });

  it('fills in every occurrence and keeps the query of the configured URL', async () => {
    const q = { name: 'q', in: 'query', required: false } as const;
    expect(await calledUrl(`${API}/a/{id}/b/{id}`, [id], { id: 'x y' })).toBe(`${API}/a/x%20y/b/x%20y`);
    expect(await calledUrl(`${API}/search?format=json`, [q], { q: 'a&b' })).toBe(`${API}/search?format=json&q=a%26b`);
  });

  it.each([
    ['refused', 'GET', new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 10.0.0.5:80' } }), 'throws', 'The API cannot be reached: ECONNREFUSED'],
    ['certificate', 'POST', new TypeError('fetch failed', { cause: { code: 'CERT_HAS_EXPIRED' } }), 'throws', 'The API cannot be reached: CERT_HAS_EXPIRED'],
    ['reset', 'GET', new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }), 'answers', 'The API returned no result: the connection was lost (ECONNRESET).'],
    ['reset', 'POST', new TypeError('terminated', { cause: { code: 'UND_ERR_SOCKET' } }), 'answers', 'The API returned no result: the connection was lost (UND_ERR_SOCKET). The call may have taken effect, so check the state there before you send it again.'],
    ['timeout', 'DELETE', new DOMException('The operation was aborted due to timeout', 'TimeoutError'), 'answers', 'The API returned no result: it did not answer in time. The call may have taken effect, so check the state there before you send it again.'],
  ] as const)('says why there is no result: %s on %s', async (_case, method, error, how, text) => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(error));
    const call = callHttpTool(makeConfig({ method }), {}, unusedBroker());
    if (how === 'throws') await expect(call).rejects.toThrow(text);
    else expect(await call).toEqual({ content: [{ type: 'text', text }], isError: true });
  });

  it('does not blame the API when the request was never sent', async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);
    const config = makeConfig({ auth: { type: 'bearer', token: { from: 'env:TEST_UNSET_TOKEN' } } });
    await expect(callHttpTool(config, {}, unusedBroker())).rejects.toThrow(/^secret_missing$/);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('uses a configured timeout_ms for the abort signal, else defaults to 30s', async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => 'ok' });
    vi.stubGlobal('fetch', mockFetch);
    const spy = vi.spyOn(AbortSignal, 'timeout');

    await callHttpTool(makeConfig({ timeout_ms: 950_000 }), {}, unusedBroker());
    expect(spy).toHaveBeenLastCalledWith(950_000);

    await callHttpTool(makeConfig(), {}, unusedBroker()); // no timeout_ms -> 30s default
    expect(spy).toHaveBeenLastCalledWith(30_000);
  });
});
