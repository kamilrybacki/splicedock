// Persistence port for Dockwatch (ADR 0017): feed runs, versioned snapshots,
// indicators, assertions, metadata cache and the replayable change log.

export interface IndicatorInput { readonly kind: string; readonly value: string; readonly severity: string }
export interface AssertionInput { readonly advisoryId: string; readonly packageKey: string; readonly withdrawn: boolean }

export interface PublishInput {
  readonly source: string;
  readonly holder: string;
  readonly runId: string;
  readonly indicators: readonly IndicatorInput[];
  readonly assertions: readonly AssertionInput[];
  readonly now: number;
}

export interface SnapshotRow { readonly source: string; readonly revision: number; readonly runId: string; readonly publishedAt: number }
export interface ChangeRow { readonly source: string; readonly revision: number; readonly kind: string; readonly createdAt: number }

export interface FeedRunInput {
  readonly id: string;
  readonly source: string;
  readonly startedAt: number;
  /** Templated URL only; never a URL carrying a credential. */
  readonly urlTemplate: string;
}

export interface FeedRunRow {
  readonly id: string;
  readonly source: string;
  readonly startedAt: number;
  /** Null while the run is still in progress (or the process died before finishing it). */
  readonly finishedAt: number | null;
  readonly status: string;
  readonly detail: string;
}

export interface DockwatchRepository {
  /** Newest feed runs first; read-only, for the admin event log. */
  listRecentRuns(limit: number): Promise<readonly FeedRunRow[]>;
  /** Takes or renews the per-source lease; false if another holder's lease is live. */
  acquireLease(source: string, holder: string, ttlMs: number, now: number): Promise<boolean>;
  releaseLease(source: string, holder: string): Promise<void>;
  startRun(run: FeedRunInput): Promise<void>;
  finishRun(id: string, status: 'ok' | 'failed', detail: string, now: number): Promise<void>;
  /** Atomic: lease re-check + snapshot + indicators + assertions + change row. Null if the lease was lost. */
  publishSnapshot(input: PublishInput, leaseTtlMs: number): Promise<SnapshotRow | null>;
  currentSnapshot(source: string): Promise<SnapshotRow | null>;
  listIndicators(source: string, revision: number): Promise<readonly IndicatorInput[]>;
  /** Fast grouped count per indicator kind for a published revision (avoids streaming 100k+ rows). */
  countIndicatorsByKind?(source: string, revision: number): Promise<Readonly<Record<string, number>>>;
  /** Indexed lookup of the indicators of one kind whose value is in `values` (chunked internally). */
  findIndicators(source: string, revision: number, kind: string, values: readonly string[]): Promise<readonly IndicatorInput[]>;
  listAssertions(source: string, revision: number): Promise<readonly AssertionInput[]>;
  /** Replayable change log, strictly after `afterRevision`. */
  changesSince(source: string, afterRevision: number, limit: number): Promise<readonly ChangeRow[]>;
  /** Drops all but the newest `keep` snapshots of every source, a limited number per call. Returns removed count. */
  pruneSnapshots(keep: number): Promise<number>;
  putMetadata(key: string, valueJson: string, fetchedAt: number, expiresAt: number): Promise<void>;
  getMetadata(key: string, now: number): Promise<string | null>;
}
