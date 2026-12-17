import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { McpJudgeCache } from './contracts/outbound/mcp-judge-cache.js';
import type { ManifestJudgeFlag } from './services/mcp-guard/assessment.js';

const MAX_CONCURRENT = 2;
const MAX_ENTRIES = 512;
const MAX_REQUESTS_PER_MINUTE = 30;
const FAILURE_TTL_MS = 15_000;
const LEASE_MS = 20_000;

type Verdict = readonly ManifestJudgeFlag[] | undefined;
type Cached = { readonly verdict: Verdict; readonly expires: number };

function readCached(value: string): Cached | undefined {
  const entry = JSON.parse(value) as { verdict?: unknown; expires?: unknown } | null;
  if (typeof entry?.expires !== 'number' || !Number.isFinite(entry.expires)) return undefined;
  if (entry.verdict !== undefined) {
    if (!Array.isArray(entry.verdict) || !entry.verdict.every(flag =>
      typeof flag?.tool === 'string' && typeof flag?.criterion === 'string' && typeof flag?.reason === 'string')) return undefined;
  }
  return { verdict: entry.verdict as Verdict, expires: entry.expires };
}

async function waitForVerdict(repo: McpJudgeCache, key: string, now: () => number): Promise<Cached | undefined> {
  const started = Date.now();
  do {
    const row = await repo.read(key, now());
    if (!row) return undefined;
    if (row.value !== null) return readCached(row.value);
    await delay(250);
  } while (Date.now() - started < LEASE_MS);
  return undefined;
}

export function createManifestVerdictCache(now: () => number, shared?: McpJudgeCache) {
  const cache = new Map<string, Cached>();
  const pending = new Map<string, Promise<Verdict>>();
  let window = { start: -Infinity, requests: 0 };

  async function produce(key: string, ttl: number, request: () => Promise<Verdict>): Promise<Cached | undefined> {
    const owner = randomUUID();
    if (shared) {
      const row = await shared.read(key, now());
      if (row) return waitForVerdict(shared, key, now);
    }
    const time = now();
    if (time - window.start >= 60_000) window = { start: time, requests: 0 };
    const budget = window;
    if (budget.requests >= MAX_REQUESTS_PER_MINUTE) return undefined;
    budget.requests++;
    if (shared && !await shared.claim(key, owner, time, time + LEASE_MS)) {
      budget.requests--;
      return waitForVerdict(shared, key, now);
    }
    const verdict = await request().catch(() => undefined);
    const expires = now() + (verdict === undefined ? FAILURE_TTL_MS : ttl);
    const entry = { verdict, expires };
    if (shared && !await shared.complete(key, owner, JSON.stringify(entry), expires)) return waitForVerdict(shared, key, now);
    return entry;
  }

  return async (key: string, ttl: number, request: () => Promise<Verdict>): Promise<Verdict> => {
    const hit = cache.get(key);
    if (hit && hit.expires > now()) return hit.verdict;
    const flight = pending.get(key);
    if (flight) return flight;
    if (pending.size >= MAX_CONCURRENT) return undefined;
    const result = produce(key, ttl, request).then(entry => {
      if (!entry || entry.expires <= now()) return undefined;
      cache.delete(key);
      if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
      cache.set(key, entry);
      return entry.verdict;
    }).catch(() => undefined).finally(() => pending.delete(key));
    pending.set(key, result);
    return result;
  };
}
