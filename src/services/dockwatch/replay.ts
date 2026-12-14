// Replays the durable Dockwatch change log into a replica's in-memory index.
// The invalidation bus is only a wake-up hint: correctness comes from polling
// `changesSince(checkpoint)`, so a dropped NOTIFY or a restart converges.
// A replica is not `ready` (and must withhold guarded calls) until it has
// drained the log, and goes not-ready again if it cannot.

import type { ChangeRow, DockwatchRepository } from '../../contracts/outbound/dockwatch.js';

export interface ChangeReplayerOptions {
  readonly repo: Pick<DockwatchRepository, 'changesSince'>;
  readonly source: string;
  /** Must be idempotent: a failed batch is retried from the failing revision. */
  readonly apply: (change: ChangeRow) => Promise<void>;
  /** Persisted checkpoint to resume from; default 0 (full replay). */
  readonly from?: number;
  readonly batch?: number;
}

export interface ChangeReplayer {
  catchUp(): Promise<void>;
  /** Bus wake-up hint; coalesces with an in-flight catch-up. */
  wake(): Promise<void>;
  ready(): boolean;
  checkpoint(): number;
}

const DEFAULT_BATCH = 100;

export function createChangeReplayer(opts: ChangeReplayerOptions): ChangeReplayer {
  const batch = opts.batch ?? DEFAULT_BATCH;
  let checkpoint = opts.from ?? 0;
  let ready = false;
  let inflight: Promise<void> | null = null;

  const drain = async (): Promise<void> => {
    try {
      for (;;) {
        const changes = await opts.repo.changesSince(opts.source, checkpoint, batch);
        if (changes.length === 0) break;
        for (const c of changes) {
          await opts.apply(c);
          checkpoint = c.revision;
        }
        if (changes.length < batch) break;
      }
      ready = true;
    } catch (err) {
      ready = false;
      throw err;
    }
  };

  const catchUp = (): Promise<void> => {
    inflight ??= drain().finally(() => { inflight = null; });
    return inflight;
  };

  return {
    catchUp,
    wake: catchUp,
    ready: () => ready,
    checkpoint: () => checkpoint,
  };
}
