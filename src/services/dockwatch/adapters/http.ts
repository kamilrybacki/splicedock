// Shared bounded-HTTP helpers for feed providers.

import { RateLimitedError } from '../../../contracts/outbound/dockwatch/provider.js';

export type FetchFn = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string>; redirect?: 'error' | 'follow' | 'manual' }) => Promise<Response>;

/** Reads a body as bytes, mapping 429/503 to RateLimitedError and enforcing a size cap. */
export async function readBytes(res: Response, cap: number, what: string): Promise<Uint8Array> {
  if (res.status === 429 || res.status === 503) {
    const ra = Number(res.headers.get('retry-after'));
    throw new RateLimitedError(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 60_000);
  }
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > cap) throw new Error(`${what}: response exceeds ${cap} bytes`);
  return buf;
}
