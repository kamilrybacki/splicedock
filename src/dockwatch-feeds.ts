// Composition: builds the configured Dockwatch feed providers and runs them on a timer.

import { randomUUID } from 'node:crypto';
import { logger } from './common/logger.js';
import type { SplicedockConfig } from './config/schema.js';
import type { DockwatchRepository } from './contracts/outbound/dockwatch.js';
import type { FeedProvider } from './contracts/outbound/dockwatch/provider.js';
import { runFeed } from './services/dockwatch/index.js';
import { indicatorSnapshotFacts } from './services/mcp-guard/snapshot-facts.js';
import type { DockwatchStatusPort } from './services/admin/adapters/fastify/routes/dockwatch.js';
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
  /** Runtime switch; when it resolves false the tick is skipped and re-checked shortly. */
  readonly enabled?: (source: string) => Promise<boolean>;
}

export const DISABLED_RECHECK_MS = 15_000;

/** Runs every provider now and then each interval; returns a stop function. */
export function startFeedLoop(d: FeedLoopDeps): () => void {
  const timers = new Set<NodeJS.Timeout>();
  const ac = new AbortController();
  const now = d.now ?? Date.now;
  const tick = async (provider: FeedProvider): Promise<number> => {
    try {
      if (d.enabled && !(await d.enabled(provider.source).catch(() => true))) return Math.min(d.intervalMs, DISABLED_RECHECK_MS);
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

type StatusRepo = Pick<DockwatchRepository, 'currentSnapshot' | 'listIndicators' | 'findIndicators'>;

/** Admin status port. Counts are cached per (source, revision): a published revision is immutable. */
export function buildDockwatchStatusPort(repo: StatusRepo, sourcesIn: readonly string[] | (() => Promise<readonly string[]>), maxAgeMs: number, now: () => number = Date.now): DockwatchStatusPort {
  const cache = new Map<string, Readonly<Record<string, number>>>();
  return {
    maxAgeMs,
    sources: async () => Promise.all((typeof sourcesIn === 'function' ? await sourcesIn() : sourcesIn).map(async (source) => {
      try {
        return await readSource(source);
      } catch (e) {
        // A failing read must not take the whole status call down; report the source as stale (fail-closed view).
        logger.warn('dockwatch status read failed', { source, error: e instanceof Error ? e.message : String(e) });
        return { source, revision: null, publishedAt: null, fresh: false, indicatorCounts: {} };
      }
    })),
  };
  async function readSource(source: string) {
      const snap = await repo.currentSnapshot(source);
      // `fresh` is the guard's own verdict, so the UI can never show green while the gate holds.
      const fresh = (await indicatorSnapshotFacts(repo, [source], maxAgeMs, now())).current;
      if (!snap) return { source, revision: null, publishedAt: null, fresh, indicatorCounts: {} };
      const k = `${source}#${snap.revision}`;
      let counts = cache.get(k);
      if (!counts) {
        const acc: Record<string, number> = {};
        for (const i of await repo.listIndicators(source, snap.revision)) acc[i.kind] = (acc[i.kind] ?? 0) + 1;
        counts = acc;
        cache.set(k, counts);
      }
      return { source, revision: snap.revision, publishedAt: snap.publishedAt, fresh, indicatorCounts: counts };
  }
}
