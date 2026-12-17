import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { registerDockwatchRoutes, type DockwatchSourceView, type DockwatchStatusPort } from '../../../src/services/admin/adapters/fastify/routes/dockwatch.js';

function build(port: DockwatchStatusPort) {
  const app = Fastify();
  registerDockwatchRoutes(app, port, () => 10_000);
  return app;
}

describe('dockwatch admin route', () => {
  it('reports per-source revision, age, freshness and counts', async () => {
    const res = await build({ maxAgeMs: 5000, sources: async (): Promise<DockwatchSourceView[]> => [
      { source: 'certpl', revision: 3, publishedAt: 9000, fresh: true, indicatorCounts: { host: 12 } },
      { source: 'threatcafe', revision: 1, publishedAt: 1000, fresh: false, indicatorCounts: { host: 1, package: 2 } },
    ] }).inject({ method: 'GET', url: '/api/v1/dockwatch' });
    const d = res.json().data;
    expect(d.healthy).toBe(false);
    expect(d.max_age_ms).toBe(5000);
    expect(d.sources[0]).toEqual({ source: 'certpl', revision: 3, published_at: 9000, age_ms: 1000, fresh: true, indicator_counts: { host: 12 } });
    expect(d.sources[1].age_ms).toBe(9000);
  });
  it('is healthy only when all sources are fresh', async () => {
    const res = await build({ maxAgeMs: 5000, sources: async () => [{ source: 'a', revision: 1, publishedAt: 9999, fresh: true, indicatorCounts: {} }] }).inject({ method: 'GET', url: '/api/v1/dockwatch' });
    expect(res.json().data.healthy).toBe(true);
  });
  it('never-published source has null revision and age', async () => {
    const res = await build({ maxAgeMs: 5000, sources: async () => [{ source: 'a', revision: null, publishedAt: null, fresh: false, indicatorCounts: {} }] }).inject({ method: 'GET', url: '/api/v1/dockwatch' });
    const s = res.json().data.sources[0];
    expect(s.revision).toBeNull();
    expect(s.age_ms).toBeNull();
    expect(res.json().data.healthy).toBe(false);
  });
});
