// Composition: builds the configured Dockwatch feed providers and runs them on a timer.

import { randomUUID } from 'node:crypto';
import { logger } from './common/logger.js';
import type { SplicedockConfig } from './config/schema.js';
import type { DockwatchRepository } from './contracts/outbound/dockwatch.js';
import type { FeedProvider } from './contracts/outbound/dockwatch/provider.js';
import { runFeed } from './services/dockwatch/index.js';
import { createCertPlProvider } from './services/dockwatch/adapters/certpl/provider.js';
import { createThreatCafeProvider } from './services/dockwatch/adapters/threatcafe/provider.js';
import { createUrlhausProvider } from './services/dockwatch/adapters/urlhaus/provider.js';

type FeedConfig = SplicedockConfig['mcp_guard']['feeds'][number];
type FetchFn = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<Response>;

export interface BuiltFeeds { readonly providers: readonly FeedProvider[]; readonly secrets: readonly string[] }

/** A feed that cannot be built (e.g. missing Auth-Key) is skipped with a warning, not fatal. */
export function buildFeedProviders(feeds: readonly FeedConfig[], env: Readonly<Record<string, string | undefined>>, fetchFn: FetchFn): BuiltFeeds {
  const providers: FeedProvider[] = [];
  const secrets: string[] = [];
  for (const f of feeds) {
    const base = f.base_url.replace(/\/+$/, '');
    if (f.type === 'certpl') providers.push(createCertPlProvider({ baseUrl: base, fetchFn }));
    else if (f.type === 'threatcafe') providers.push(createThreatCafeProvider({ baseUrl: base, fetchFn, publicKeyPem: f.public_key_pem, keyId: f.key_id }));
    else {
      const key = env[f.auth_key_env];
      if (!key || key.trim() === '') { logger.warn('dockwatch feed skipped: auth key env not set', { feed: 'urlhaus', env: f.auth_key_env }); continue; }
      secrets.push(key);
      providers.push(createUrlhausProvider({ baseUrl: base, fetchFn, authKey: key }));
    }
  }
  return { providers, secrets };
}

export interface FeedLoopDeps {
  readonly repo: DockwatchRepository;
  readonly built: BuiltFeeds;
  readonly intervalMs: number;
  readonly holder: string;
  /** Called after a snapshot was published, so the guard can re-evaluate admissions. */
  readonly onPublished: () => Promise<unknown>;
  readonly now?: () => number;
}

/** Runs every provider now and then each interval; returns a stop function. */
export function startFeedLoop(d: FeedLoopDeps): () => void {
  const timers = new Set<NodeJS.Timeout>();
  const ac = new AbortController();
  const now = d.now ?? Date.now;
  const tick = async (provider: FeedProvider): Promise<number> => {
    try {
      const out = await runFeed({ repo: d.repo, provider, holder: d.holder, now, leaseTtlMs: Math.max(d.intervalMs, 600_000), runId: randomUUID(), secrets: d.built.secrets });
      if (out.status === 'published') await d.onPublished().catch(() => undefined);
      if (out.status === 'failed' || out.status === 'aborted') logger.warn('dockwatch feed run did not publish', { source: provider.source, status: out.status, reason: out.reason });
      return out.status === 'rate-limited' ? out.retryAfterMs : d.intervalMs;
    } catch (e) {
      logger.warn('dockwatch feed run threw', { source: provider.source, error: e instanceof Error ? e.message : String(e) });
      return d.intervalMs;
    }
  };
  const loop = (provider: FeedProvider): void => {
    void tick(provider).then((next) => {
      if (ac.signal.aborted) return;
      const t = setTimeout(() => { timers.delete(t); loop(provider); }, next);
      t.unref();
      timers.add(t);
    });
  };
  for (const p of d.built.providers) loop(p);
  return () => { ac.abort(); for (const t of timers) clearTimeout(t); timers.clear(); };
}
