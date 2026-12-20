// Skill usage: counts SKILL.md reads (resources/read or the skills__* tools), persists them as additive hourly
// buckets shared by every replica, and serves the 24h read model the admin
// UI shows. Prometheus gets a process-local counter (the scraper sums pods).
//
// A flush is one transaction; the pending counts are only dropped after it
// commits. If a commit succeeds but the caller never learns of it, the next
// flush re-sends and the bucket over-counts by that batch. That is accepted:
// usage figures are advisory, unlike the tool metrics that carry a seq.

import type { MetricsPort } from '../../contracts/outbound/metrics.js';
import type { SkillUsageRepository, SkillUsageRow } from '../../contracts/outbound/repositories.js';
import { logger } from '../../common/logger.js';
import { HOURS, hourOf } from '../metrics/hourly.js';

export type SkillReadOutcome = 'ok' | 'not_found' | 'integrity' | 'not_ready';

/** How the skill was read: MCP `resources/read`, or a `skills__*` fallback tool. */
export type SkillReadVia = 'resource' | 'tool';

export interface SkillReadEvent {
  /** Registry path of the skill; undefined when the URI matched no visible skill. */
  skill: string | undefined;
  profile: string;
  outcome: SkillReadOutcome;
  /** Defaults to `resource`. */
  via?: SkillReadVia;
}

export interface SkillUsageStat {
  reads24h: number;
  lastRead: number;
}

export interface SkillUsageTop extends SkillUsageStat {
  skill: string;
}

export interface SkillUsageOptions {
  store: SkillUsageRepository;
  metrics: Pick<MetricsPort, 'skillReads'>;
  now?: () => number;
  /** Flush period; 0 disables the timer (tests flush by hand). */
  flushMs?: number;
}

/** Buckets older than this are deleted on flush. */
const RETENTION_DAYS = 30;
const DEFAULT_FLUSH_MS = 30_000;
const UNKNOWN = 'unknown';

const keyOf = (skill: string, profile: string, hour: number): string => `${skill}\u0000${profile}\u0000${hour}`;

export class SkillUsageRecorder {
  private readonly store: SkillUsageRepository;
  private readonly metrics: Pick<MetricsPort, 'skillReads'>;
  private readonly now: () => number;
  private readonly flushMs: number;
  private pending = new Map<string, SkillUsageRow>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(opts: SkillUsageOptions) {
    this.store = opts.store;
    this.metrics = opts.metrics;
    this.now = opts.now ?? Date.now;
    this.flushMs = opts.flushMs ?? DEFAULT_FLUSH_MS;
  }

  /** Count one read. Only successful reads are persisted; every outcome reaches Prometheus. */
  record(event: SkillReadEvent): void {
    this.metrics.skillReads.inc({
      skill: event.skill ?? UNKNOWN,
      profile: event.profile,
      outcome: event.outcome,
      via: event.via ?? 'resource',
    });
    if (event.outcome !== 'ok' || event.skill === undefined) return;
    const ts = this.now();
    const hour = hourOf(ts);
    const key = keyOf(event.skill, event.profile, hour);
    const cur = this.pending.get(key);
    this.pending.set(key, {
      skill: event.skill,
      profile: event.profile,
      hour,
      reads: (cur?.reads ?? 0) + 1,
      last_ts: ts,
    });
  }

  start(): void {
    if (this.flushMs <= 0 || this.timer !== undefined) return;
    this.timer = setInterval(() => { void this.flush(); }, this.flushMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    await this.flush();
  }

  /** Write pending counts. On failure they stay pending for the next flush. */
  async flush(): Promise<void> {
    if (this.pending.size === 0) return;
    const batch = this.pending;
    this.pending = new Map();
    try {
      await this.store.addSkillUsage([...batch.values()]);
      await this.store.pruneSkillUsage(hourOf(this.now()) - RETENTION_DAYS * 24);
    } catch (error) {
      logger.warn('skill usage flush failed; will retry', { error: error instanceof Error ? error.message : String(error) });
      this.restore(batch);
    }
  }

  /** Put an unwritten batch back, merging with anything recorded meanwhile. */
  private restore(batch: ReadonlyMap<string, SkillUsageRow>): void {
    for (const [key, row] of batch) {
      const cur = this.pending.get(key);
      this.pending.set(key, cur === undefined ? row : {
        ...cur, reads: cur.reads + row.reads, last_ts: Math.max(cur.last_ts, row.last_ts),
      });
    }
  }

  /** Per-skill reads over the last 24h, stored buckets plus unflushed counts. */
  async stats(): Promise<Map<string, SkillUsageStat>> {
    const since = hourOf(this.now()) - (HOURS - 1);
    const rows = [...(await this.store.listSkillUsage(since)), ...this.pendingSince(since)];
    const out = new Map<string, SkillUsageStat>();
    for (const r of rows) {
      const cur = out.get(r.skill);
      out.set(r.skill, {
        reads24h: (cur?.reads24h ?? 0) + r.reads,
        lastRead: Math.max(cur?.lastRead ?? 0, r.last_ts),
      });
    }
    return out;
  }

  /** The `n` most-read skills over the last 24h. */
  async top(n: number): Promise<SkillUsageTop[]> {
    const stats = await this.stats();
    return [...stats]
      .map(([skill, s]) => ({ skill, ...s }))
      .sort((a, b) => b.reads24h - a.reads24h || b.lastRead - a.lastRead || a.skill.localeCompare(b.skill))
      .slice(0, n);
  }

  private pendingSince(hour: number): SkillUsageRow[] {
    return [...this.pending.values()].filter((r) => r.hour >= hour);
  }
}

