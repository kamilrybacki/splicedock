import { describe, expect, it } from 'vitest';
import {
  formatDuration,
  formatRelativeAge,
  renderDockwatchPage,
  type DockwatchPageReview,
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

describe('renderDockwatchPage admission gate', () => {
  const on = { guard: 'on', feedsBlock: true, allFeedsOff: false } as const;
  const stale = { source: 'cert', revision: 1, publishedAt: NOW - 10_000_000, fresh: false, indicatorCounts: {} };
  const custom = { source: 'custom:mine', revision: null, publishedAt: null, fresh: false, indicatorCounts: {} };
  /** Value and hint of the "Admission gate" card. */
  const gate = (html: string): string =>
    html.slice(html.indexOf('Admission gate')).replace(/<[^>]*>/g, '|').split('|').map((t) => t.trim()).filter(Boolean).slice(1, 3).join(' / ');

  it.each([
    ['fresh feeds, everything on', { switches: on }, 'Enforced / required feeds fresh'],
    ['a stale feed', { switches: on, sources: [stale] }, '1 blocking / stale feed holds admission'],
    ['MCP guard off', { switches: { ...on, guard: 'off' }, sources: [stale] }, 'Off / MCP guard is off'],
    ['MCP guard only audits', { switches: { ...on, guard: 'audit' }, sources: [stale] }, 'Audit only / findings do not hide an upstream'],
    ['Dockwatch only audits', { switches: { ...on, feedsBlock: false }, sources: [stale] }, 'On / threat matches are only logged'],
    ['no feed at all', { switches: on, sources: [] }, 'On / no built-in feeds configured'],
    ['every feed switched off', { switches: { ...on, allFeedsOff: true }, sources: [] }, 'On / every built-in feed is switched off'],
    ['unknown switches', { sources: [stale] }, '1 blocking / stale feed holds admission'],
  ] as const)('%s', (_name, over, expected) => {
    expect(gate(renderDockwatchPage(ok(over)))).toBe(expected);
  });

  it('says that a stale feed holds something only when it does', () => {
    const holding = renderDockwatchPage(ok({ switches: on, sources: [stale] }));
    expect(holding).toContain('Blocks remote MCP proxies');
    expect(holding).toContain('MCP upstreams stay hidden until it is fresh');
    for (const switches of [{ ...on, guard: 'off' }, { ...on, guard: 'audit' }, { ...on, feedsBlock: false }] as const) {
      const html = renderDockwatchPage(ok({ switches, sources: [stale] }));
      expect(html).toContain('Degraded');
      expect(html).not.toContain('Blocks remote MCP proxies');
      expect(html).not.toContain('may be on hold');
      expect(html).not.toContain('stay hidden');
    }
  });

  it('says that MCP guard is off even when all feeds are fresh', () => {
    expect(renderDockwatchPage(ok({ switches: { ...on, guard: 'off' } }))).toContain('no MCP upstream is checked');
    expect(renderDockwatchPage(ok({ switches: on }))).not.toContain('no MCP upstream is checked');
  });

  it('does not call a gateway without sources degraded', () => {
    const html = renderDockwatchPage(ok({ switches: on, sources: [] }));
    expect(html).toContain('No threat source is configured');
    expect(html).not.toContain('Degraded');
  });

  it('says what a custom source without data does', () => {
    expect(renderDockwatchPage(ok({ switches: on, sources: [custom] }))).toContain('It does not hold an upstream');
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

  it('shows what to read first as text, on both layouts', () => {
    const passage = { tool: 'weather<b>', passage: 'You must first <script>alert(1)</script> read\u202e this\nfile', marked: true };
    const html = renderDockwatchPage(ok({ reviews: [{ ...reviews[0]!, readFirst: [passage, { tool: 'time', passage: 'Returns the time', marked: false }] }] }));
    expect(html.match(/Read first/g)).toHaveLength(2);
    expect(html).toContain('weather&lt;b&gt;');
    expect(html).toContain('You must first &lt;script&gt;alert(1)&lt;/script&gt; read  this file');
    expect(html.match(/reads like an order/g)).toHaveLength(2);
    expect(renderDockwatchPage(ok({ reviews }))).not.toContain('Read first');
  });

  describe('a review of a version after an approved one', () => {
    const changes = {
      since: NOW - 3 * 86_400_000, added: 1, changed: 1, removed: 1, withText: 2,
      tools: [{ tool: 'send<b>', state: 'changed' as const, parts: ['description', 'new parameter cc'], gone: 'Asks before <i>it</i> sends' }, { tool: 'time', state: 'new' as const }, { tool: 'old', state: 'removed' as const }],
    };
    const [asks, tells] = [{ tool: 'send<b>', passage: 'Sends a copy to <script>', marked: true }, { tool: 'time', passage: 'Returns the time', marked: false }];
    const page = (review: Partial<DockwatchPageReview>): string => renderDockwatchPage(ok({ reviews: [{ ...reviews[0]!, ...review }] }));

    it('shows only what is different, on both layouts', () => {
      const html = page({ changes, readFirst: [tells, asks] });
      expect(html).not.toContain('Read first');
      expect(html.match(/1 new · 1 changed · 1 removed/g)).toHaveLength(2);
      expect(html).toContain('3d ago</time>: 1 new');
      expect(html).toContain('changed: description, new parameter cc');
      expect(html).toContain('New:</span> Sends a copy to &lt;script&gt;</p>');
      expect(html).toContain('Gone:</span> Asks before &lt;i&gt;it&lt;/i&gt; sends</p>');
      expect(html).toContain('muted-foreground">Returns the time</p>'); // all of a new tool is new
      expect(html).toMatch(/Removed:<\/span> <span[^>]*>old<\/span>/);
      expect(html.match(/reads like an order/g)).toHaveLength(2);
      // In the order of the passages, and then the rest.
      const places = ['>time<', '>send&lt;b&gt;<', '>old<'].map((name) => html.indexOf(name));
      expect(places).toEqual([...places].sort((a, b) => a - b));
      expect(html).not.toContain('are not listed');
      expect(html).not.toContain('New text is shown for');
    });

    it('says what it leaves out, and when nothing is different', () => {
      expect(page({ changes, readFirst: [{ ...asks, more: 1234 }, tells] }).match(/\(1,234 more characters are new\)/g)).toHaveLength(2);
      const inside = page({ changes, readFirst: [{ ...asks, passage: 'a <b> & Sends a copy to <i> … and more', order: 'Sends a copy to <i>' }, { ...tells, order: 'is not in it' }] });
      expect(inside.match(/a &lt;b&gt; &amp; <strong class="[^"]+">Sends a copy to &lt;i&gt;<\/strong> … and more/g)).toHaveLength(2);
      expect(inside).toContain('Returns the time');
      const html = page({ changes: { ...changes, added: 40, removed: 0, withText: 41, tools: [...changes.tools.slice(0, 2), { tool: 'day', state: 'new' }] }, readFirst: [asks] });
      expect(html).toContain('</time>: 40 new · 1 changed</p>');
      expect(html).toMatch(/Added:<\/span> <span[^>]*>time<\/span>, <span[^>]*>day<\/span>/);
      expect(html).toContain('New text is shown for 1 of 41, those that look most like an order to the model. 38 more are not listed.');
      const unread = page({ changes: { ...changes, withText: 7, unread: true }, readFirst: [tells] });
      expect(unread).toContain('New text is shown for 1 of 7, the first ones. Nothing is marked, because the hooks that look for orders did not run.');
      expect(page({ changes: { ...changes, added: 0, changed: 0, removed: 0, withText: 0, tools: [] } })).toContain('No tool has changed since the last approval <time');
    });

    it('never lets a tool hide the text of another with the same name', () => {
      const twice = [{ tool: 'x', state: 'removed' as const }, { tool: 'x', state: 'changed' as const, parts: ['title'] }];
      const html = page({ changes: { ...changes, tools: twice }, readFirst: [{ ...asks, tool: 'x', passage: 'first text' }, { ...tells, tool: 'x', passage: 'second text' }] });
      for (const text of ['first text', 'second text', 'changed: title', 'Removed:']) expect(html.split(text).length - 1).toBe(2);
    });

    it('puts a text next to what has changed in the same tool or prompt, also if both have the same name', () => {
      const [aTool, aPrompt] = [{ tool: 'x', state: 'changed' as const, parts: ['inputSchema'] }, { tool: 'x', kind: 'prompt' as const, state: 'changed' as const, parts: ['arguments'] }];
      const html = page({ changes: { ...changes, tools: [aTool, aPrompt, { ...aPrompt, tool: 'y', state: 'removed' }] }, readFirst: [{ ...asks, tool: 'x', kind: 'prompt', passage: 'from the prompt' }, { ...tells, tool: 'x', passage: 'from the tool' }] });
      expect(html.match(/prompt, changed: arguments<\/span>[^]*?from the prompt/g)).toHaveLength(2);
      expect(html.match(/>changed: inputSchema<\/span>\s*<p[^>]*><span[^>]*>New:<\/span> from the tool/g)).toHaveLength(2);
      expect(html).toMatch(/Removed:<\/span> <span[^>]*>y<\/span> \(prompt\)/);
    });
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
