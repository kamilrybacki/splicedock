// Composition: builds the configured Dockwatch feed providers and runs them on a timer.

import { randomUUID } from 'node:crypto';
import { logger } from './common/logger.js';
import type { SplicedockConfig } from './config/schema.js';
import type { DockwatchRepository } from './contracts/outbound/dockwatch.js';
import { FeedNotConfiguredError, RateLimitedError, type FeedProvider } from './contracts/outbound/dockwatch/provider.js';
import { runFeed } from './services/dockwatch/index.js';
import { indicatorSnapshotFacts } from './services/mcp-guard/snapshot-facts.js';
import type { DockwatchStatusPort } from './services/admin/adapters/fastify/routes/dockwatch.js';
import { createCertPlProvider } from './services/dockwatch/adapters/certpl/provider.js';
import { createThreatCafeProvider } from './services/dockwatch/adapters/threatcafe/provider.js';
import { createUrlhausProvider } from './services/dockwatch/adapters/urlhaus/provider.js';

type FeedConfig = SplicedockConfig['mcp_guard']['feeds'][number];
type FetchFn = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string>; redirect?: 'error' | 'follow' | 'manual' }) => Promise<Response>;

export interface BuiltFeeds {
  readonly providers: readonly FeedProvider[];
  /** Redaction list; a function is re-read at failure time so keys swapped at runtime stay masked. */
  readonly secrets: readonly string[] | (() => readonly string[]);
  /** False while a source has no credential (urlhaus without a key); other sources are always configured. */
  readonly configured: (source: string) => Promise<boolean>;
}

/** Live credential sources, resolved at every fetch (env, else the admin-UI value). */
export interface FeedKeys {
  readonly urlhaus: () => Promise<string | undefined>;
  /** True while any key exists, even one that cannot be read now; defaults to "a key resolves". */
  readonly urlhausPresent?: () => Promise<boolean>;
}

const URLHAUS_SOURCE = 'urlhaus:hosts';
/** Keys remembered for redaction: the current one plus a few replaced ones that may still be in flight. */
const REMEMBERED_KEYS = 4;

/** Every configured feed is built; urlhaus looks its Auth-Key up per fetch and idles while there is none. */
export function buildFeedProviders(feeds: readonly FeedConfig[], keys: FeedKeys, fetchFn: FetchFn): BuiltFeeds {
  const providers: FeedProvider[] = [];
  const seen: string[] = [];
  const remember = (k: string | undefined): string | undefined => {
    const v = k?.trim();
    if (v && !seen.includes(v)) { seen.push(v); if (seen.length > REMEMBERED_KEYS) seen.shift(); }
    return v || undefined;
  };
  const urlhausKey = async (): Promise<string | undefined> => remember(await keys.urlhaus());
  for (const f of feeds) {
    const base = f.base_url.replace(/\/+$/, '');
    if (f.type === 'certpl') providers.push(createCertPlProvider({ baseUrl: base, fetchFn }));
    else if (f.type === 'threatcafe') providers.push(createThreatCafeProvider({ baseUrl: base, fetchFn, publicKeyPem: f.public_key_pem, keyId: f.key_id }));
    else providers.push(createUrlhausProvider({ baseUrl: base, fetchFn, getAuthKey: urlhausKey }));
  }
  return {
    providers,
    secrets: () => [...seen],
    configured: async (source) => (source !== URLHAUS_SOURCE ? true : keys.urlhausPresent ? keys.urlhausPresent() : (await urlhausKey()) !== undefined),
  };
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
  /** Per-fetch deadline passed to every run; defaults to FETCH_TIMEOUT_MS. */
  readonly fetchTimeoutMs?: number;
  /** Per-source interval; falls back to `intervalMs` when it returns undefined. */
  readonly intervalOf?: (source: string) => number | undefined;
  /** Age at which the list of a source counts as too old. */
  readonly maxAgeOf?: (source: string) => number | undefined;
}

/** Copies of a list that stay in the database: the one in use, and two that a check in progress may still read. */
export const KEPT_SNAPSHOTS = 3;
export const DISABLED_RECHECK_MS = 15_000;
/** A feed with no credential is re-checked this often, so a key set in the admin UI is picked up quickly. */
export const NOT_CONFIGURED_RECHECK_MS = 60_000;
/** Bounds for the pause that a rate-limited source asks for: the shortest refresh time there is, and an hour. */
const MIN_RETRY_MS = 60_000;
const MAX_RETRY_MS = 3_600_000;
/** The longest delay of a Node.js timer. A longer one would fire at once. */
const MAX_TIMER_MS = 2_147_483_647;

/** Stop function that also lets the caller run feeds immediately (e.g. after the API key changed). */
export type FeedLoopHandle = (() => void) & {
  /** Reset the timer and run now (all feeds, or only `source`); a kick during a run queues exactly one re-run. */
  readonly kick: (source?: string) => void;
  /**
   * Make the running loops match `next`: add new sources (run immediately), replace a source whose
   * provider object changed, stop sources that are gone. The same object is left untouched.
   */
  readonly reconcile: (providers: readonly FeedProvider[]) => void;
};

interface FeedLoop {
  readonly stop: () => void;
}

function safeRunProvider(provider: FeedProvider): FeedProvider {
  if (!provider.source.startsWith('custom:')) return provider;
  return {
    source: provider.source,
    ...(provider.maxVanishFraction !== undefined ? { maxVanishFraction: provider.maxVanishFraction } : {}),
    ...(provider.definition !== undefined ? { definition: provider.definition } : {}),
    async fetchFeed(req) {
      try {
        return await provider.fetchFeed(req);
      } catch (error) {
        if (error instanceof FeedNotConfiguredError || error instanceof RateLimitedError) throw error;
        return Promise.reject(new Error('Custom source fetch or processing failed'));
      }
    },
  };
}

/** Runs every provider now and then each interval; returns a stop function with `.kick` and `.reconcile`. */
export function startFeedLoop(d: FeedLoopDeps): FeedLoopHandle {
  const timers = new Map<string, NodeJS.Timeout>();
  const kickers = new Map<string, () => void>();
  const loops = new Map<string, FeedLoop>();
  const active = new Map<string, FeedProvider>();
  const ac = new AbortController();
  const now = d.now ?? Date.now;
  const intervalFor = (source: string): number => d.intervalOf?.(source) ?? d.intervalMs;

  const tick = async (provider: FeedProvider): Promise<number> => {
    const interval = intervalFor(provider.source);
    const maxAge = d.maxAgeOf?.(provider.source);
    try {
      if (d.enabled && !(await d.enabled(provider.source).catch(() => true))) return Math.min(interval, DISABLED_RECHECK_MS);
      const out = await runFeed({
        repo: d.repo,
        provider: safeRunProvider(provider),
        holder: d.holder,
        now,
        leaseTtlMs: Math.max(interval, 600_000),
        runId: randomUUID(),
        secrets: d.built.secrets,
        signal: ac.signal,
        ...(d.fetchTimeoutMs !== undefined ? { fetchTimeoutMs: d.fetchTimeoutMs } : {}),
        ...(provider.maxVanishFraction !== undefined ? { maxVanishFraction: provider.maxVanishFraction } : {}),
        intervalMs: interval,
        ...(maxAge !== undefined ? { maxAgeMs: maxAge } : {}),
      });
      if (out.status === 'published') {
        await d.onPublished().catch(() => undefined);
        await d.repo.pruneSnapshots(KEPT_SNAPSHOTS).catch((e: unknown) => {
          if (!ac.signal.aborted) logger.warn('dockwatch old lists not deleted', { error: e instanceof Error ? e.message : String(e) });
        });
      }
      if (out.status === 'skipped' && out.reason === 'no-auth-key') {
        logger.warn('dockwatch feed idle: no auth key (set the env var or add it in Guard → Guard settings)', { source: provider.source });
        return Math.min(interval, NOT_CONFIGURED_RECHECK_MS);
      }
      // Another replica is mid-run (e.g. a key was just saved here): look again soon rather than after a full interval.
      if (out.status === 'skipped' && out.reason === 'lease-held') return Math.min(interval, NOT_CONFIGURED_RECHECK_MS);
      if (out.status === 'failed' || out.status === 'aborted') logger.warn('dockwatch feed run did not publish', { source: provider.source, status: out.status, reason: out.reason });
      if (out.status === 'aborted') return Math.min(interval, out.retryAfterMs ?? interval);
      if (out.status === 'rate-limited') return Math.min(Math.max(out.retryAfterMs, MIN_RETRY_MS), MAX_RETRY_MS);
      return interval;
    } catch (e) {
      logger.warn('dockwatch feed run threw', { source: provider.source, error: e instanceof Error ? e.message : String(e) });
      return interval;
    }
  };

  const loop = (provider: FeedProvider): FeedLoop => {
    let running = false;
    let again = false;
    let dead = false;
    const schedule = (next: number): void => {
      if (dead || ac.signal.aborted) return;
      const old = timers.get(provider.source);
      if (old) clearTimeout(old);
      const t = setTimeout(() => { timers.delete(provider.source); void run(); }, Math.min(next, MAX_TIMER_MS));
      t.unref();
      timers.set(provider.source, t);
    };
    const run = async (): Promise<void> => {
      if (dead) return;
      if (running) { again = true; return; }
      running = true;
      let next = intervalFor(provider.source);
      try {
        // A kick that lands mid-run re-runs once afterwards, so a key changed during an in-flight fetch is re-evaluated.
        do { again = false; next = await tick(provider); } while (again && !dead && !ac.signal.aborted);
      } catch { next = intervalFor(provider.source); } finally { running = false; if (!dead) schedule(next); }
    };
    kickers.set(provider.source, () => {
      if (dead || ac.signal.aborted) return;
      if (running) { again = true; return; }
      const t = timers.get(provider.source);
      if (t) { clearTimeout(t); timers.delete(provider.source); }
      void run();
    });
    void run();
    return {
      stop: (): void => {
        dead = true;
        const t = timers.get(provider.source);
        if (t) { clearTimeout(t); timers.delete(provider.source); }
        kickers.delete(provider.source);
      },
    };
  };

  const reconcile = (providers: readonly FeedProvider[]): void => {
    if (ac.signal.aborted) return;
    const wanted = new Set<string>();
    for (const provider of providers) {
      wanted.add(provider.source);
      if (active.get(provider.source) === provider) continue;
      loops.get(provider.source)?.stop();
      active.set(provider.source, provider);
      loops.set(provider.source, loop(provider));
    }
    for (const source of [...active.keys()]) {
      if (wanted.has(source)) continue;
      loops.get(source)?.stop();
      loops.delete(source);
      active.delete(source);
    }
  };

  reconcile(d.built.providers);

  const stop = (): void => { ac.abort(); for (const t of timers.values()) clearTimeout(t); timers.clear(); };
  return Object.assign(stop, {
    kick: (source?: string): void => { for (const [src, k] of kickers) if (source === undefined || src === source) k(); },
    reconcile,
  });
}

type StatusRepo = Pick<DockwatchRepository, 'currentSnapshot' | 'listIndicators' | 'findIndicators' | 'countIndicatorsByKind'>;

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
        if (repo.countIndicatorsByKind) {
          counts = await repo.countIndicatorsByKind(source, snap.revision);
        } else {
          const acc: Record<string, number> = {};
          for (const i of await repo.listIndicators(source, snap.revision)) acc[i.kind] = (acc[i.kind] ?? 0) + 1;
          counts = acc;
        }
        cache.set(k, counts);
      }
      return { source, revision: snap.revision, publishedAt: snap.publishedAt, fresh, indicatorCounts: counts };
  }
}
