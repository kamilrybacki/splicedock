import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SHARED_SCRIPTS } from '../../../src/services/admin/adapters/fastify/web/scripts.js';

interface Call {
  readonly input: unknown;
  readonly init: { method?: string; body?: unknown; headers?: Headers };
}

/** Runs the shared admin script against a fake browser and records what reaches the real fetch. */
function loadWrappedFetch(): { fetch: (input: string, init?: object) => Promise<unknown>; calls: Call[] } {
  const calls: Call[] = [];
  const window: Record<string, unknown> = {
    fetch: (input: unknown, init: Call['init']) => {
      calls.push({ input, init });
      return Promise.resolve({ ok: true });
    },
  };
  runInNewContext(SHARED_SCRIPTS, {
    window,
    document: { addEventListener: () => undefined },
    location: { origin: 'https://splicedock.example' },
    Headers,
    HTMLFormElement: class {},
    Object,
    String,
  });
  return { fetch: window.fetch as (input: string, init?: object) => Promise<unknown>, calls };
}

describe('shared admin fetch wrapper', () => {
  it('gives a bodyless same-origin POST a JSON content type and body', async () => {
    // Behind HTTP/2 proxies an empty POST arrives chunked; Fastify 5 answers 415 when
    // such a request has no content type, which broke Rescan, logout and consent links.
    const { fetch, calls } = loadWrappedFetch();
    await fetch('/admin/skills/refresh', { method: 'POST', headers: { 'x-splicedock-csrf': '1' } });
    const sent = calls[0]?.init;
    expect(sent?.headers?.get('content-type')).toBe('application/json');
    expect(sent?.body).toBe('{}');
    expect(sent?.headers?.get('x-splicedock-csrf')).toBe('1');
  });

  it('adds the content type even when the caller passed no headers', async () => {
    const { fetch, calls } = loadWrappedFetch();
    await fetch('/admin/logout', { method: 'POST' });
    expect(calls[0]?.init.headers?.get('content-type')).toBe('application/json');
    expect(calls[0]?.init.body).toBe('{}');
  });

  it('treats an explicit null body like a missing one', async () => {
    const { fetch, calls } = loadWrappedFetch();
    await fetch('/admin/skills/refresh', { method: 'POST', body: null });
    expect(calls[0]?.init.body).toBe('{}');
    expect(calls[0]?.init.headers?.get('content-type')).toBe('application/json');
  });

  it('leaves a POST that already has a body and content type untouched', async () => {
    const { fetch, calls } = loadWrappedFetch();
    await fetch('/admin/x', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hello' });
    expect(calls[0]?.init.headers?.get('content-type')).toBe('text/plain');
    expect(calls[0]?.init.body).toBe('hello');
  });

  it('does not touch GET requests or cross-origin POSTs', async () => {
    const { fetch, calls } = loadWrappedFetch();
    await fetch('/admin/skills');
    await fetch('https://elsewhere.example/x', { method: 'POST' });
    expect(calls[0]?.init.body).toBeUndefined();
    expect(calls[1]?.init.body).toBeUndefined();
    expect(calls[1]?.init.headers).toBeUndefined();
  });
});
