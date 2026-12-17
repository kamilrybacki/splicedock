// Read-only admin route exposing Dockwatch feed health (ADR 0017): per required source,
// the current snapshot revision, age, freshness and indicator counts by kind.

import type { FastifyInstance } from 'fastify';

export interface DockwatchSourceView {
  readonly source: string;
  readonly revision: number | null;
  readonly publishedAt: number | null;
  /** False when there is no snapshot or it is older than the guard's max age (holds remote proxies). */
  readonly fresh: boolean;
  readonly indicatorCounts: Readonly<Record<string, number>>;
}

/** Port supplied by the composition root so the admin layer never imports dockwatch/mcp-guard. */
export interface DockwatchStatusPort {
  readonly maxAgeMs: number;
  sources(): Promise<readonly DockwatchSourceView[]>;
  /** Recent feed runs and guard decisions, newest first (Dockwatch page event log). */
  events?(limit: number): Promise<readonly { readonly at: number; readonly level: 'ok' | 'info' | 'warn' | 'error'; readonly category: 'feed' | 'guard'; readonly subject: string; readonly message: string; readonly count: number }[]>;
}

export function registerDockwatchRoutes(app: FastifyInstance, port: DockwatchStatusPort, now: () => number = Date.now): void {
  app.get('/api/v1/dockwatch', async (_req, reply) => {
    const sources = await port.sources();
    const t = now();
    return reply.send({
      data: {
        max_age_ms: port.maxAgeMs,
        healthy: sources.length > 0 && sources.every(s => s.fresh),
        sources: sources.map(s => ({
          source: s.source,
          revision: s.revision,
          published_at: s.publishedAt,
          age_ms: s.publishedAt === null ? null : Math.max(0, t - s.publishedAt),
          fresh: s.fresh,
          indicator_counts: s.indicatorCounts,
        })),
      },
    });
  });
}
