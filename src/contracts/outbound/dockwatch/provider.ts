import type { AssertionInput, IndicatorInput } from '../dockwatch.js';

export interface FeedRequest {
  /** Opaque resume point returned by the previous successful run; null = initial sync. */
  readonly cursor: string | null;
  readonly signal?: AbortSignal;
}

export interface FeedResult {
  /** Entries to add or replace. */
  readonly indicators: readonly IndicatorInput[];
  readonly assertions: readonly AssertionInput[];
  /** Whole-package advisories seen as withdrawn: their indicators are retracted. */
  readonly retractedAdvisories: readonly string[];
  readonly nextCursor: string | null;
  /** True when the result is the complete feed (replace), false for a delta (merge). */
  readonly full: boolean;
  /** URL template recorded on the run; never the real URL if it carries a credential. */
  readonly urlTemplate: string;
}

export interface FeedProvider {
  readonly source: string;
  /** Optional override for the scheduler's vanished-indicator abort ratio (0..1; default 0.1). */
  readonly maxVanishFraction?: number;
  /** Changes with what the operator asked the source to deliver. Lists of two definitions are not compared by size. */
  readonly definition?: string;
  fetchFeed(req: FeedRequest): Promise<FeedResult>;
}

/** HTTP 429 / 503 with Retry-After; the scheduler backs off instead of failing hard. */
export class RateLimitedError extends Error {
  constructor(readonly retryAfterMs: number) {
    super(`rate limited, retry after ${retryAfterMs}ms`);
    this.name = 'RateLimitedError';
  }
}

/** The provider has no credential to call its source with; the run is skipped (nothing is sent) and retried later. */
export class FeedNotConfiguredError extends Error {
  constructor(readonly reason: 'no-auth-key') {
    super(`feed not configured: ${reason}`);
    this.name = 'FeedNotConfiguredError';
  }
}
