import { describe, expect, it } from 'vitest';
import {
  formatDuration,
  formatRelativeAge,
  renderDockwatchPage,
  type DockwatchPageState,
} from '../../../src/services/admin/adapters/fastify/web/pages/dockwatch.js';

const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const XSS = '<script>alert(1)</script>';

function ok(over: Partial<Extract<DockwatchPageState, { kind: 'ok' }>> = {}): DockwatchPageState {
  return {
    kind: 'ok',
    maxAgeMs: 3_600_000,
    now: NOW,
    sources: [
      { source: 'urlhaus', revision: 7, publishedAt: NOW - 120_000, fresh: true, indicatorCounts: { host: 5, package: 2 } },
    ],
    ...over,
  };
}

describe('formatRelativeAge', () => {
  it('buckets ages', () => {
    expect(formatRelativeAge(10_000)).toBe('just now');
    expect(formatRelativeAge(5 * 60_000)).toBe('5m ago');
    expect(formatRelativeAge(3 * 3_600_000)).toBe('3h ago');
    expect(formatRelativeAge(2 * 86_400_000)).toBe('2d ago');
  });
});

describe('formatDuration', () => {
  it('uses at most two units', () => {
    expect(formatDuration(3_600_000)).toBe('1h');
    expect(formatDuration(90_061_000)).toBe('1d 1h');
    expect(formatDuration(45_000)).toBe('45s');
  });
});

describe('renderDockwatchPage', () => {
  it('shows healthy badge, revision, age and sorted indicator chips', () => {
    const html = renderDockwatchPage(ok());
    expect(html).toContain('Healthy');
    expect(html).toContain('urlhaus');
    expect(html).toContain('2m ago');
    expect(html).toContain('stale after 1h');
    expect(html.indexOf('host')).toBeLessThan(html.indexOf('package'));
    expect(html).not.toContain('Blocks remote MCP proxies');
  });

  it('flags stale sources as degraded and blocking', () => {
    const html = renderDockwatchPage(
      ok({ sources: [{ source: 'cert', revision: 1, publishedAt: NOW - 10_000_000, fresh: false, indicatorCounts: {} }] }),
    );
    expect(html).toContain('Degraded');
    expect(html).toContain('Blocks remote MCP proxies');
    expect(html).toContain('stale or has never been published');
  });

  it('treats never-published sources as blocking with a dash for age', () => {
    const html = renderDockwatchPage(
      ok({ sources: [{ source: 'new', revision: null, publishedAt: null, fresh: true, indicatorCounts: {} }] }),
    );
    expect(html).toContain('never published');
    expect(html).toContain('Blocks remote MCP proxies');
    expect(html).toContain('Degraded');
  });

  it('renders not-configured and error states', () => {
    expect(renderDockwatchPage({ kind: 'not_configured' })).toContain('Dockwatch not configured');
    const err = renderDockwatchPage({ kind: 'error', message: XSS });
    expect(err).toContain('Dockwatch unavailable');
    expect(err).toContain('Retry');
    expect(err).not.toContain(XSS);
  });

  it('escapes source names and indicator kinds', () => {
    const html = renderDockwatchPage(
      ok({ sources: [{ source: XSS, revision: 1, publishedAt: NOW, fresh: true, indicatorCounts: { [XSS]: 1 } }] }),
    );
    expect(html).not.toContain(XSS);
  });
});
