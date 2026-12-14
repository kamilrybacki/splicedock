// One feed refresh: lease -> fetch -> merge -> guard thresholds -> atomic publish.
// A failed or aborted run never changes the current snapshot.

import type { AssertionInput, DockwatchRepository, IndicatorInput } from '../../contracts/outbound/dockwatch.js';
import { FeedNotConfiguredError, RateLimitedError, type FeedProvider, type FeedResult } from '../../contracts/outbound/dockwatch/provider.js';
import { redactSecrets } from './redact.js';

export interface RunOptions {
  readonly repo: DockwatchRepository;
  readonly provider: FeedProvider;
  readonly holder: string;
  readonly now: () => number;
  readonly leaseTtlMs: number;
  readonly runId: string;
  /** Strings that must never appear in stored or thrown text; a function is read at failure time (live keys). */
  readonly secrets?: readonly string[] | (() => readonly string[]);
  /** Deadline measured from the start of the provider fetch until just before publishing (fetch plus merge). Default FETCH_TIMEOUT_MS. */
  readonly fetchTimeoutMs?: number;
  /** Aborts an in-flight fetch early (loop shutdown), on top of the deadline. */
  readonly signal?: AbortSignal;
  /** Abort if more than this fraction of existing indicators vanish. Default 0.1. */
  readonly maxVanishFraction?: number;
  /** Full-feed size window versus the previous snapshot, e.g. [0.5, 2]. */
  readonly sizeWindow?: readonly [number, number];
}

export type RunOutcome =
  | { readonly status: 'published'; readonly revision: number }
  | { readonly status: 'skipped'; readonly reason: 'lease-held' | 'no-auth-key' }
  | { readonly status: 'rate-limited'; readonly retryAfterMs: number }
  | { readonly status: 'aborted' | 'failed'; readonly reason: string };

/** A feed fetch that has not finished by then is abandoned, so a hung body cannot pin the lease or the loop. */
export const FETCH_TIMEOUT_MS = 120_000;
const CURSOR_TTL_MS = 3650 * 24 * 3_600_000;
const key = (i: IndicatorInput): string => `${i.kind}\u0000${i.value}`;
/** `eco:@scope/name@1.0` -> `eco:@scope/name` (a leading @ is part of the name). */
const packageOf = (v: string): string => { const at = v.lastIndexOf('@'); return at > 0 ? v.slice(0, at) : v; };
const akey = (a: AssertionInput): string => `${a.advisoryId}\u0000${a.packageKey}`;

export async function runFeed(o: RunOptions): Promise<RunOutcome> {
  const { repo, provider } = o;
  const secrets = (): readonly string[] => (typeof o.secrets === 'function' ? o.secrets() : (o.secrets ?? []));
  const clean = (e: unknown): string => redactSecrets(e instanceof Error ? e.message : String(e), secrets());
  if (!(await repo.acquireLease(provider.source, o.holder, o.leaseTtlMs, o.now()))) {
    return { status: 'skipped', reason: 'lease-held' };
  }
  let started = false;
  const finish = async (status: 'ok' | 'failed', detail: string): Promise<void> => {
    if (started) await repo.finishRun(o.runId, status, detail, o.now());
  };
  try {
    const cursorKey = `cursor:${provider.source}`;
    const prevCursor = await repo.getMetadata(cursorKey, o.now());
    const startedAt = performance.now();
    const result = await fetchWithDeadline(provider, prevCursor, o);
    // The timer and the abort listener cannot run while a provider spins or after it has already
    // resolved, so the outcome is re-checked here: a result is never used after abort or deadline.
    assertLive(o, startedAt);
    await repo.startRun({ id: o.runId, source: provider.source, startedAt: o.now(), urlTemplate: result.urlTemplate });
    started = true;

    const cur = await repo.currentSnapshot(provider.source);
    const prevInd = cur ? await repo.listIndicators(provider.source, cur.revision) : [];
    const prevAsr = cur ? await repo.listAssertions(provider.source, cur.revision) : [];

    const retracted = new Set(result.retractedAdvisories);
    const ind = new Map<string, IndicatorInput>();
    const asr = new Map<string, AssertionInput>();
    if (!result.full) {
      // A retraction only drops a package when no other active advisory still asserts it.
      const stillAsserted = new Set(prevAsr.filter((a) => !retracted.has(a.advisoryId) && !a.withdrawn).map((a) => a.packageKey));
      const dropped = new Set(prevAsr.filter((a) => retracted.has(a.advisoryId) && !stillAsserted.has(a.packageKey)).map((a) => a.packageKey));
      for (const i of result.indicators) dropped.add(packageOf(i.value));
      for (const i of prevInd) if (!dropped.has(packageOf(i.value))) ind.set(key(i), i);
      for (const a of prevAsr) if (!retracted.has(a.advisoryId)) asr.set(akey(a), a);
    }
    for (const i of result.indicators) ind.set(key(i), i);
    for (const a of result.assertions) asr.set(akey(a), a.withdrawn ? { ...a, withdrawn: true } : a);

    const explained = prevInd.filter((i) => !ind.has(key(i)) && retractedPkgs(prevAsr, retracted).has(packageOf(i.value))).length;
    const abort = checkThresholds(o, prevInd.length, ind.size + explained, result.full);
    if (abort) {
      await finish('failed', abort);
      return { status: 'aborted', reason: abort };
    }

    // Materialize first, check last: a large feed can cross the deadline while the arrays are built.
    const indicators = [...ind.values()];
    const assertions = [...asr.values()];
    assertLive(o, startedAt);
    const snap = await repo.publishSnapshot(
      { source: provider.source, holder: o.holder, runId: o.runId, now: o.now(), indicators, assertions },
      o.leaseTtlMs,
    );
    if (!snap) {
      await finish('failed', 'lease lost before publish');
      return { status: 'failed', reason: 'lease lost before publish' };
    }
    if (result.nextCursor !== null) await repo.putMetadata(cursorKey, result.nextCursor, o.now(), o.now() + CURSOR_TTL_MS);
    await finish('ok', `revision ${snap.revision}`);
    return { status: 'published', revision: snap.revision };
  } catch (e) {
    if (e instanceof FeedNotConfiguredError) return { status: 'skipped', reason: e.reason };
    if (e instanceof RateLimitedError) {
      await finish('failed', 'rate limited');
      return { status: 'rate-limited', retryAfterMs: e.retryAfterMs };
    }
    const reason = clean(e);
    await finish('failed', reason).catch(() => {});
    return { status: 'failed', reason };
  } finally {
    await repo.releaseLease(provider.source, o.holder).catch(() => {});
  }
}

/**
 * Runs the provider under a deadline. The signal reaches fetch (which then aborts the body read), and the
 * race guarantees the run ends even if a provider or fetch implementation ignores the signal. The message is
 * fixed: nothing from the request or a credential can reach it.
 */
async function fetchWithDeadline(provider: FeedProvider, cursor: string | null, o: RunOptions): Promise<FeedResult> {
  const ms = o.fetchTimeoutMs ?? FETCH_TIMEOUT_MS;
  // An already-aborted run (loop shutdown) must not reach the provider, and so never the network.
  if (o.signal?.aborted) throw new Error(ABORTED_MESSAGE);
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), ms);
  timer.unref();
  const signal = o.signal ? AbortSignal.any([o.signal, deadline.signal]) : deadline.signal;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error(deadline.signal.aborted ? `feed fetch timed out after ${ms}ms` : ABORTED_MESSAGE));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  aborted.catch(() => undefined);
  try {
    return await Promise.race([provider.fetchFeed({ cursor, signal }), aborted]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

const ABORTED_MESSAGE = 'feed fetch aborted';

/** Throws (fixed messages) once the run was aborted or its fetch deadline has passed, measured from `startedAt`. */
function assertLive(o: RunOptions, startedAt: number): void {
  if (o.signal?.aborted) throw new Error(ABORTED_MESSAGE);
  const ms = o.fetchTimeoutMs ?? FETCH_TIMEOUT_MS;
  if (performance.now() - startedAt >= ms) throw new Error(`feed fetch timed out after ${ms}ms`);
}

/** Packages whose loss is explained by an explicit withdrawal, not by a silent vanish. */
function retractedPkgs(prevAsr: readonly AssertionInput[], retracted: ReadonlySet<string>): Set<string> {
  return new Set(prevAsr.filter((a) => retracted.has(a.advisoryId)).map((a) => a.packageKey));
}

function checkThresholds(o: RunOptions, before: number, after: number, full: boolean): string | null {
  if (before === 0) return null;
  const maxVanish = o.maxVanishFraction ?? 0.1;
  if (after < before && (before - after) / before > maxVanish) {
    return `abort: ${before - after} of ${before} indicators vanished (> ${maxVanish * 100}%)`;
  }
  if (full && o.sizeWindow) {
    const [lo, hi] = o.sizeWindow;
    if (after < before * lo || after > before * hi) return `abort: feed size ${after} outside ${lo}x-${hi}x of previous ${before}`;
  }
  return null;
}
