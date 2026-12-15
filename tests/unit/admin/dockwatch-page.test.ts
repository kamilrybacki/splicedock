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

describe('renderDockwatchPage event log', () => {
  const events = [
    { at: NOW - 60_000, level: 'warn' as const, category: 'guard' as const, subject: 'mcp_proxy:vault', message: 'held: awaiting-review', count: 3 },
    { at: NOW - 3_600_000, level: 'ok' as const, category: 'feed' as const, subject: 'urlhaus:hosts', message: 'published revision 6', count: 1 },
    { at: NOW - 7_200_000, level: 'error' as const, category: 'feed' as const, subject: XSS, message: XSS, count: 1 },
  ];

  it('renders an Event log panel with subjects, messages and repeat counts', () => {
    const html = renderDockwatchPage(ok({ events }));
    expect(html).toContain('Event log');
    expect(html).toContain('mcp_proxy:vault');
    expect(html).toContain('held: awaiting-review');
    expect(html).toContain('×3');
    expect(html).toContain('published revision 6');
  });

  it('escapes event text', () => {
    const html = renderDockwatchPage(ok({ events }));
    expect(html).not.toContain(XSS);
    expect(html).toContain('&lt;script&gt;');
  });

  it('shows an empty state when there are no events', () => {
    expect(renderDockwatchPage(ok({ events: [] }))).toContain('No events yet');
  });

  it('omits the panel when the port offers no events', () => {
    expect(renderDockwatchPage(ok())).not.toContain('Event log');
  });

  it('shows a notice when the event log could not be read', () => {
    expect(renderDockwatchPage(ok({ eventsError: true }))).toContain('Event log unavailable');
  });
});

describe('renderDockwatchPage awaiting approval', () => {
  const reviews = [
    { subjectKey: 'mcp_proxy:vault', subjectDigest: 'sd1', findingsDigest: 'fd1', reasons: ['awaiting-review'], since: NOW - 3_600_000 },
    { subjectKey: XSS, subjectDigest: 'sd"2', findingsDigest: 'fd2', reasons: [XSS], since: NOW - 60_000 },
  ];

  it('lists held subjects with the reason, count and Approve/Reject controls', () => {
    const html = renderDockwatchPage(ok({ reviews }));
    expect(html).toContain('Awaiting approval');
    expect(html).toContain('mcp_proxy:vault');
    expect(html).toContain('awaiting-review');
    expect(html).toContain('1h ago');
    expect(html).toContain('data-review-decision="approved"');
    expect(html).toContain('data-review-decision="rejected"');
    expect(html).toContain('data-subject-digest="sd1"');
    expect(html).toContain('/admin/approvals');
  });

  it('escapes subjects, digests and reasons', () => {
    const html = renderDockwatchPage(ok({ reviews }));
    expect(html).not.toContain(XSS);
    expect(html).not.toContain('sd"2');
  });

  it('says nothing is waiting when the list is empty', () => {
    expect(renderDockwatchPage(ok({ reviews: [] }))).toContain('Nothing is waiting for approval');
  });

  it('omits the panel when the gateway has no review port', () => {
    expect(renderDockwatchPage(ok())).not.toContain('Awaiting approval');
  });

  it('shows a notice when reviews could not be read', () => {
    expect(renderDockwatchPage(ok({ reviewsError: true }))).toContain('Approval queue unavailable');
  });

  it('puts the approval queue before the sources', () => {
    const html = renderDockwatchPage(ok({ reviews }));
    expect(html.indexOf('Awaiting approval')).toBeLessThan(html.indexOf('Sources'));
  });

  it('renders unified source modes without CUSTOM/BUNDLED labels and event filter controls', () => {
    const html = renderDockwatchPage(
      ok({
        sources: [
          { source: 'urlhaus:hosts', revision: 7, publishedAt: NOW - 120_000, fresh: true, indicatorCounts: { host: 5 } },
          { source: 'custom:my-feed', revision: 2, publishedAt: NOW - 60_000, fresh: true, indicatorCounts: { host: 3 } },
        ],
        events: [
          { at: NOW - 60_000, level: 'warn', category: 'guard', subject: 'mcp_proxy:vault', message: 'held: awaiting-review', count: 1 },
        ],
      }),
    );
    expect(html).not.toContain('>BUNDLED<');
    expect(html).not.toContain('>CUSTOM<');
    expect(html).toContain('fail-closed');
    expect(html).toContain('data-dw-event-filter="warn"');
    expect(html).toContain('id="dw-event-search"');
  });
});
