import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { FeedNotConfiguredError, RateLimitedError } from '../../../src/contracts/outbound/dockwatch/provider.js';
import { createGuardedFetchText } from '../../../src/services/dockwatch-sources/adapters/fetcher.js';

type RequestFn = typeof import('node:https').request;

interface FakeResponse extends EventEmitter {
  statusCode: number;
  headers: Record<string, string>;
  resume: () => void;
  destroy: () => void;
}

interface FakeRequest extends EventEmitter {
  destroy: () => void;
  end: () => void;
}

interface Plan {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  readonly chunks?: readonly string[];
  readonly error?: Error;
  readonly hang?: boolean;
}

interface Recorder {
  readonly fn: RequestFn;
  readonly calls: { url: URL; options: { headers?: Record<string, string> } }[];
  readonly destroyed: () => number;
  readonly ended: () => number;
}

function makeRequest(plan: Plan): Recorder {
  const calls: { url: URL; options: { headers?: Record<string, string> } }[] = [];
  let destroyed = 0;
  let ended = 0;
  const fn = (
    url: URL,
    options: { headers?: Record<string, string> },
    callback: (res: FakeResponse) => void,
  ): FakeRequest => {
    calls.push({ url, options });
    const req = new EventEmitter() as unknown as FakeRequest;
    req.destroy = () => {
      destroyed += 1;
    };
    req.end = () => {
      ended += 1;
    };
    if (plan.hang === true) return req;
    if (plan.error !== undefined) {
      const error = plan.error;
      process.nextTick(() => req.emit('error', error));
      return req;
    }
    const res = new EventEmitter() as unknown as FakeResponse;
    res.statusCode = plan.status ?? 200;
    res.headers = plan.headers ?? {};
    res.resume = () => {};
    res.destroy = () => {};
    process.nextTick(() => {
      callback(res);
      process.nextTick(() => {
        for (const chunk of plan.chunks ?? []) res.emit('data', Buffer.from(chunk));
        res.emit('end');
      });
    });
    return req;
  };
  return { fn: fn as unknown as RequestFn, calls, destroyed: () => destroyed, ended: () => ended };
}

interface SpecOverrides {
  readonly url?: string;
  readonly secretRef?: string;
  readonly secretHeader?: string;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

function spec(over: SpecOverrides = {}): { url: string; secretRef?: string; secretHeader?: string; timeoutMs: number; maxBytes: number } {
  return { url: 'https://example.com/feed', timeoutMs: 1000, maxBytes: 1024, ...over };
}

const noSecret = async (): Promise<string | undefined> => undefined;

async function rejection(p: Promise<string>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    if (e instanceof Error) return e;
    throw new Error('non-error rejection', { cause: e });
  }
  throw new Error('expected rejection');
}

describe('createGuardedFetchText', () => {
  it('fetches and decodes a utf-8 body', async () => {
    const rec = makeRequest({ status: 200, chunks: ['he', 'llo'] });
    const fetchText = createGuardedFetchText({ resolveSecret: noSecret, request: rec.fn });
    await expect(fetchText(spec())).resolves.toBe('hello');
    expect(rec.calls).toHaveLength(1);
    expect(rec.calls[0].url.href).toBe('https://example.com/feed');
  });

  it('refuses redirects', async () => {
    const rec = makeRequest({ status: 302, headers: { location: 'https://evil.example' } });
    const fetchText = createGuardedFetchText({ resolveSecret: noSecret, request: rec.fn });
    await expect(fetchText(spec())).rejects.toThrow('redirect refused');
  });

  it('maps 429 with Retry-After seconds to RateLimitedError', async () => {
    const rec = makeRequest({ status: 429, headers: { 'retry-after': '5' } });
    const fetchText = createGuardedFetchText({ resolveSecret: noSecret, request: rec.fn });
    const err = await rejection(fetchText(spec()));
    expect(err).toBeInstanceOf(RateLimitedError);
    expect((err as RateLimitedError).retryAfterMs).toBe(5000);
  });

  it('defaults Retry-After to 60s and caps it at 1h', async () => {
    const missing = makeRequest({ status: 503 });
    const a = await rejection(createGuardedFetchText({ resolveSecret: noSecret, request: missing.fn })(spec()));
    expect((a as RateLimitedError).retryAfterMs).toBe(60_000);
    const huge = makeRequest({ status: 503, headers: { 'retry-after': '999999' } });
    const b = await rejection(createGuardedFetchText({ resolveSecret: noSecret, request: huge.fn })(spec()));
    expect((b as RateLimitedError).retryAfterMs).toBe(3_600_000);
  });

  it('rejects other non-2xx statuses', async () => {
    const rec = makeRequest({ status: 500 });
    const fetchText = createGuardedFetchText({ resolveSecret: noSecret, request: rec.fn });
    await expect(fetchText(spec())).rejects.toThrow('http 500');
  });

  it('aborts a body that exceeds maxBytes', async () => {
    const rec = makeRequest({ status: 200, chunks: ['aaaa', 'bbbb'] });
    const fetchText = createGuardedFetchText({ resolveSecret: noSecret, request: rec.fn });
    await expect(fetchText(spec({ maxBytes: 4 }))).rejects.toThrow('response too large');
    expect(rec.destroyed()).toBeGreaterThan(0);
  });

  it('times out', async () => {
    const rec = makeRequest({ hang: true });
    const fetchText = createGuardedFetchText({ resolveSecret: noSecret, request: rec.fn });
    await expect(fetchText(spec({ timeoutMs: 20 }))).rejects.toThrow('timeout');
    expect(rec.destroyed()).toBeGreaterThan(0);
  });

  it('rejects a non-https url before any request', async () => {
    const rec = makeRequest({ status: 200 });
    const fetchText = createGuardedFetchText({ resolveSecret: noSecret, request: rec.fn });
    await expect(fetchText(spec({ url: 'http://example.com/feed' }))).rejects.toThrow(/https/);
    expect(rec.calls).toHaveLength(0);
  });

  it('rejects a url with userinfo before any request', async () => {
    const rec = makeRequest({ status: 200 });
    const fetchText = createGuardedFetchText({ resolveSecret: noSecret, request: rec.fn });
    await expect(fetchText(spec({ url: 'https://user:pass@example.com/feed' }))).rejects.toThrow(/userinfo/);
    expect(rec.calls).toHaveLength(0);
  });

  it('fails with FeedNotConfiguredError when the secret is missing or invalid', async () => {
    const rec = makeRequest({ status: 200 });
    const missing = createGuardedFetchText({ resolveSecret: async () => undefined, request: rec.fn });
    await expect(missing(spec({ secretRef: 'my-token' }))).rejects.toBeInstanceOf(FeedNotConfiguredError);
    const invalid = createGuardedFetchText({ resolveSecret: async () => 'ab', request: rec.fn });
    await expect(invalid(spec({ secretRef: 'my-token' }))).rejects.toBeInstanceOf(FeedNotConfiguredError);
    expect(rec.calls).toHaveLength(0);
  });

  it('never leaks the secret into an error message', async () => {
    const secret = 'supersecretvalue';
    const rec = makeRequest({ error: new Error(`connect failed for ${secret}`) });
    const fetchText = createGuardedFetchText({ resolveSecret: async () => secret, request: rec.fn });
    const err = await rejection(fetchText(spec({ secretRef: 'my-token' })));
    expect(err.message).not.toContain(secret);
    expect(err.message).toContain('[REDACTED]');
  });

  it('sends the secret as a bearer Authorization header plus fixed headers', async () => {
    const rec = makeRequest({ status: 200, chunks: ['ok'] });
    const fetchText = createGuardedFetchText({ resolveSecret: async () => 'abcdef', request: rec.fn });
    await fetchText(spec({ secretRef: 'my-token' }));
    const headers = rec.calls[0].options.headers ?? {};
    expect(headers.Authorization).toBe('Bearer abcdef');
    expect(headers.Accept).toBe('*/*');
    expect(headers['User-Agent']).toBe('splicedock-dockwatch');
  });

  it('honours a custom secret header and sends the secret verbatim', async () => {
    const rec = makeRequest({ status: 200, chunks: ['ok'] });
    const fetchText = createGuardedFetchText({ resolveSecret: async () => 'abcdef', request: rec.fn });
    await fetchText(spec({ secretRef: 'my-token', secretHeader: 'X-Api-Key' }));
    const headers = rec.calls[0].options.headers ?? {};
    expect(headers['X-Api-Key']).toBe('abcdef');
    expect(headers.Authorization).toBeUndefined();
  });

  it('sends no Authorization header without a secretRef and flushes the request with end()', async () => {
    const rec = makeRequest({ status: 200, chunks: ['ok'] });
    const fetchText = createGuardedFetchText({ resolveSecret: noSecret, request: rec.fn });
    await fetchText(spec());
    expect((rec.calls[0].options.headers ?? {}).Authorization).toBeUndefined();
    expect(rec.ended()).toBe(1);
  });
});
