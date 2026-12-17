import { afterEach, expect, it, vi } from 'vitest';
import { httpProvider, SHADOW_RESPONSE_MAX_BYTES } from '../../src/services/shadow/model.js';
import type { ShadowFeatures } from '../../src/contracts/outbound/shadow/model.js';

const input: ShadowFeatures = { tool: 'gh', profile: 'ops', subcommand_class: 'read', argc_bucket: 2, flags_present: [], cwd_class: 'none' };
const signal = new AbortController().signal;
const answer = (body: string, status = 200) => vi.fn(async () => new Response(body, { status }));

afterEach(() => { vi.unstubAllGlobals(); });

it('is unavailable without an endpoint and never calls fetch', async () => {
  const fetch = answer('{}');
  vi.stubGlobal('fetch', fetch);
  await expect(httpProvider(() => undefined)(input, signal)).rejects.toThrow('unavailable');
  expect(fetch).not.toHaveBeenCalled();
});

it('posts only the features, refuses redirects and returns the validated prediction', async () => {
  const fetch = answer(JSON.stringify({ label: 'allow', confidence: 0.75, extra: 'dropped' }));
  vi.stubGlobal('fetch', fetch);
  await expect(httpProvider(() => 'https://m.internal/p')(input, signal)).resolves.toEqual({ label: 'allow', confidence: 0.75 });
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('https://m.internal/p');
  expect(init).toMatchObject({ method: 'POST', redirect: 'error', signal });
  expect(JSON.parse(String(init.body))).toEqual({ features: input });
  expect(new Headers(init.headers).get('authorization')).toBeNull();
});

it('rejects a non-2xx status, an oversized body, invalid JSON and an invalid prediction', async () => {
  const provider = httpProvider(() => 'https://m.internal/p');
  vi.stubGlobal('fetch', answer('{}', 503));
  await expect(provider(input, signal)).rejects.toThrow('http_503');
  vi.stubGlobal('fetch', answer(' '.repeat(SHADOW_RESPONSE_MAX_BYTES + 1)));
  await expect(provider(input, signal)).rejects.toThrow('invalid_response');
  vi.stubGlobal('fetch', answer('not json'));
  await expect(provider(input, signal)).rejects.toThrow();
  vi.stubGlobal('fetch', answer(JSON.stringify({ label: 'maybe', confidence: 2 })));
  await expect(provider(input, signal)).rejects.toThrow('invalid_response');
});
