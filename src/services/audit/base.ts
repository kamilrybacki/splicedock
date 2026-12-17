// Ring buffer of policy/tool call decisions for the WebUI Overview & Audit feed.
// When backed by an AuditRepository, recent entries are flushed to the shared DB
// so they survive pod restarts and stay consistent across replicas. Long-term
// retention remains Loki's job (the structured stdout logger keeps emitting).

import type { AuditRepository } from '../../contracts/outbound/repositories.js';
import { logger } from '../../common/logger.js';

export interface AuditEntry {
  ts: number;            // Date.now()
  tool: string;
  decision: 'allow' | 'deny' | 'approval';
  rule?: string;
  argv_len: number;          // count only; argv content is never recorded
  request_id?: string;
}

export type AuditListener = (entry: AuditEntry) => void;

const PRUNE_EVERY = 200;

export class AuditBuffer {
  private buf: AuditEntry[];
  private idx = 0;
  private size = 0;
  private listeners: AuditListener[] = [];
  private pending: AuditEntry[] = [];
  private flushHandle: NodeJS.Timeout | null = null;
  private flushChain: Promise<void> = Promise.resolve();
  private writtenSincePrune = 0;

  constructor(
    private readonly capacity = 2000,
    private readonly store: AuditRepository | null = null,
    private readonly flushIntervalMs = 5_000,
  ) {
    this.buf = new Array(capacity);
  }

  /** Hydrate recent entries from the DB and start periodic persistence. */
  async start(): Promise<void> {
    if (this.store) {
      try {
        const rows = await this.store.listAuditEvents(this.capacity);
        // Hydrate oldest-first so recent() returns newest-first; do not fire SSE listeners.
        for (let i = rows.length - 1; i >= 0; i--) {
          this.insertLocal(rows[i]!);
        }
      } catch (err) {
        logger.warn('audit buffer hydration failed', { err: String(err) });
      }
      if (this.flushIntervalMs > 0) {
        this.flushHandle = setInterval(() => {
          this.flush().catch((err) => logger.warn('audit buffer flush failed', { err: String(err) }));
        }, this.flushIntervalMs);
        this.flushHandle.unref?.();
      }
    }
  }

  async stop(): Promise<void> {
    if (this.flushHandle) {
      clearInterval(this.flushHandle);
      this.flushHandle = null;
    }
    try {
      await this.flush();
    } catch (err) {
      logger.warn('audit buffer final flush failed', { err: String(err) });
    }
  }

  push(entry: AuditEntry): void {
    this.insertLocal(entry);
    if (this.store) {
      this.pending.push(entry);
      if (this.pending.length > this.capacity) {
        this.pending.splice(0, this.pending.length - this.capacity);
      }
    }
    for (const fn of this.listeners) {
      try { fn(entry); } catch { /* listener errors must not break the producer */ }
    }
  }

  private insertLocal(entry: AuditEntry): void {
    this.buf[this.idx] = entry;
    this.idx = (this.idx + 1) % this.capacity;
    if (this.size < this.capacity) this.size++;
  }

  /** Persist buffered entries to the DB, serialised across concurrent calls. */
  flush(): Promise<void> {
    const run = this.flushChain.catch(() => undefined).then(() => this.flushOnce());
    this.flushChain = run;
    return run;
  }

  private async flushOnce(): Promise<void> {
    if (!this.store || this.pending.length === 0) return;
    const batch = this.pending;
    this.pending = [];
    try {
      await this.store.appendAuditEvents(batch);
    } catch (err) {
      // Put failed batch back ahead of any newer entries, bounded by capacity.
      this.pending = [...batch, ...this.pending];
      if (this.pending.length > this.capacity) {
        this.pending.splice(0, this.pending.length - this.capacity);
      }
      throw err;
    }
    this.writtenSincePrune += batch.length;
    if (this.writtenSincePrune >= PRUNE_EVERY) {
      this.writtenSincePrune = 0;
      await this.store.pruneAuditEvents(this.capacity);
    }
  }

  /** Most recent `limit` entries from this process's local ring, newest first. */
  recent(limit: number, opts: { tool?: string; decision?: 'allow' | 'deny' | 'approval' } = {}): AuditEntry[] {
    const out: AuditEntry[] = [];
    // Walk backwards from the most recent slot.
    let i = this.idx - 1;
    if (i < 0) i += this.capacity;
    let scanned = 0;
    while (scanned < this.size && out.length < limit) {
      const entry = this.buf[i];
      if (
        entry !== undefined &&
        (opts.tool === undefined || entry.tool === opts.tool) &&
        (opts.decision === undefined || entry.decision === opts.decision)
      ) {
        out.push(entry);
      }
      i = i - 1;
      if (i < 0) i += this.capacity;
      scanned++;
    }
    return out;
  }

  /**
   * Cluster-wide recent entries (newest first). When a DB store is configured,
   * flushes local pending entries and queries the shared table so all replicas
   * and freshly started pods show the same recent traffic; falls back to the
   * local ring if the store is absent or temporarily unavailable.
   */
  async recentCluster(
    limit: number,
    opts: { tool?: string; decision?: 'allow' | 'deny' | 'approval' } = {},
  ): Promise<AuditEntry[]> {
    if (!this.store) return this.recent(limit, opts);
    try {
      await this.flush();
      return await this.store.listAuditEvents(limit, opts);
    } catch (err) {
      logger.warn('audit buffer cluster read failed; using local ring', { err: String(err) });
      return this.recent(limit, opts);
    }
  }

  subscribe(fn: AuditListener): () => void {
    this.listeners.push(fn);
    return () => {
      const i = this.listeners.indexOf(fn);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  get length(): number { return this.size; }
}
