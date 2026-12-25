import { describe, it, expect, vi, afterEach } from 'vitest';
import { callHttpTool } from '../../../src/services/tools/adapters/http/driver.js';
import { UnansweredCallError } from '../../../src/common/unanswered.js';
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

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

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

  it('names no part of an address that cannot be called', async () => {
    const noKey = "The 'url' of this tool must not contain a user name or a password. Set 'auth' with the type 'basic'";
    expect(await calledUrl('https://someone:hunter2@api.example.com/items', [], {})).toBe(noKey);
    expect(await calledUrl('https://someone@api.example.com/items', [], {})).toBe(noKey);
    expect(await calledUrl('https://api example.com:hunter2/items', [], {})).toBe("The 'url' of this tool is not a valid address");
    expect(await calledUrl(`${API}/users/a@example.com`, [], {})).toBe(`${API}/users/a@example.com`);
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

  const failed = (code: string, message = 'fetch failed') => new TypeError(message, { cause: { code, message: `${code} 10.0.0.5:80` } });
  const CHECK_FIRST = ' The call may have taken effect, so check the state there before you send it again.';
  it.each([
    ['refused', 'GET', failed('ECONNREFUSED'), Error, 'The API cannot be reached: ECONNREFUSED'],
    ['certificate', 'POST', failed('CERT_HAS_EXPIRED'), Error, 'The API cannot be reached: CERT_HAS_EXPIRED'],
    ['no http:// in the URL', 'POST', new TypeError('fetch failed', { cause: new Error('unknown scheme') }), Error, 'The API cannot be reached: unknown scheme'],
    ['reset', 'GET', failed('ECONNRESET'), UnansweredCallError, 'The API returned no result: the connection was lost (ECONNRESET).'],
    ['reset', 'POST', failed('UND_ERR_SOCKET', 'terminated'), UnansweredCallError, `The API returned no result: the connection was lost (UND_ERR_SOCKET).${CHECK_FIRST}`],
    ['timeout', 'DELETE', new DOMException('The operation was aborted due to timeout', 'TimeoutError'), UnansweredCallError, `The API returned no result: it did not answer in time.${CHECK_FIRST}`],
  ] as const)('says why there is no result: %s on %s', async (_case, method, error, type, text) => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(error));
    const reason = await callHttpTool(makeConfig({ method }), {}, unusedBroker()).catch((thrown: unknown) => thrown);
    expect(reason).toBeInstanceOf(type);
    expect((reason as Error).message).toBe(text);
  });

  it('says that a call may have run when an earlier attempt lost its connection', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(failed('ECONNRESET')).mockRejectedValue(failed('ECONNREFUSED'));
    vi.stubGlobal('fetch', fetch);
    const config = makeConfig({ method: 'POST', retry: { max_attempts: 3, backoff_ms: 1 } });
    await expect(callHttpTool(config, {}, unusedBroker())).rejects.toThrow(`The API returned no result: the connection was lost (ECONNRESET).${CHECK_FIRST}`);
    expect(fetch).toHaveBeenCalledTimes(3);

    // The credential is gone at the second attempt: the first one still counts.
    vi.stubEnv('TEST_RETRY_TOKEN', 'x');
    fetch.mockReset().mockImplementation(async () => { vi.stubEnv('TEST_RETRY_TOKEN', undefined); throw failed('ECONNRESET'); });
    await expect(callHttpTool({ ...config, auth: { type: 'bearer', token: { from: 'env:TEST_RETRY_TOKEN' } } }, {}, unusedBroker())).rejects.toThrow('may have taken effect');
    expect(fetch).toHaveBeenCalledTimes(1);

    // No attempt arrived.
    fetch.mockReset().mockRejectedValue(failed('ECONNREFUSED'));
    await expect(callHttpTool(config, {}, unusedBroker())).rejects.toThrow('The API cannot be reached: ECONNREFUSED');
  });

  it('sends a change only with the path parameter that names its object', async () => {
    const fetch = vi.fn(async (_url: string) => new Response('ok'));
    vi.stubGlobal('fetch', fetch);
    const call = async (method: HttpToolConfig['method'], param: Partial<typeof optional> & { default?: string }, args: Record<string, string>) =>
      (await callHttpTool(makeConfig({ method, url: `${API}/items/{id}`, params: [{ ...optional, ...param }] }), args, unusedBroker())).content[0]!.text;
    const missing = "Missing required parameter 'id'";
    for (const method of ['DELETE', 'POST', 'PUT', 'PATCH'] as const) {
      expect(await call(method, {}, {})).toBe(missing);
      expect(await call(method, {}, { id: '' })).toBe(missing);
      expect(await call(method, { default: '7' }, { id: '' })).toBe(missing);
    }
    expect(fetch).not.toHaveBeenCalled();
    await call('DELETE', {}, { id: '1' });
    await call('DELETE', { default: '7' }, {});
    await call('POST', { default: '' }, {}); // the config says that the path may end there
    await call('GET', {}, {});
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${API}/items/1`, `${API}/items/7`, `${API}/items/`, `${API}/items/`]);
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
