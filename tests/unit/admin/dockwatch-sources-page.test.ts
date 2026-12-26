import { describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { ADMIN_SESSION_COOKIE } from '../../../src/services/admin/adapters/fastify/auth.js';
import { registerWebUiRoutes } from '../../../src/services/admin/adapters/fastify/web.js';
import type {
  CustomSourceSummary,
  CustomSourcesPort,
  WebUiOptions,
} from '../../../src/services/admin/adapters/fastify/web/types.js';
import { renderDockwatchPage } from '../../../src/services/admin/adapters/fastify/web/pages/dockwatch.js';
import {
  renderCustomSourcesSection,
  type CustomSourcesView,
} from '../../../src/services/admin/adapters/fastify/web/pages/dockwatch-sources.js';
import { DOCKWATCH_SOURCES_SCRIPT } from '../../../src/services/admin/adapters/fastify/web/pages/dockwatch-sources-script.js';

const NOW = Date.UTC(2026, 11, 15, 10, 0, 0);

function source(over: Partial<CustomSourceSummary> = {}): CustomSourceSummary {
  return {
    id: 'my-blocklist',
    name: 'My blocklist',
    description: 'a custom feed',
    activeVersion: 2,
    latestVersion: 3,
    mode: 'audit',
    updatedAt: NOW,
    snapshot: { fetchedAt: NOW - 60_000, indicators: 42, stale: false },
    ...over,
  };
}

const state = { kind: 'not_configured' } as const;

describe('custom sources section', () => {
  it('renders nothing when the view is absent', () => {
    expect(renderCustomSourcesSection(undefined)).toBe('');
  });

  it('renders an unavailable note instead of a half table', () => {
    const html = renderCustomSourcesSection({ unavailable: true });
    expect(html).toContain('Custom sources unavailable');
    expect(html).toContain('Could not read the custom sources');
    expect(html).not.toContain('data-source-row');
  });

  it('renders an empty state plus the editor', () => {
    const html = renderCustomSourcesSection({ sources: [], template: { id: 'starter' } });
    expect(html).toContain('Custom sources');
    expect(html).toContain('No custom sources yet.');
    expect(html).toContain('dockwatch-source-editor');
    expect(html).toContain('dockwatch-source-validate');
    expect(html).toContain('dockwatch-source-save');
    expect(html).toContain('starter');
  });

  it('explains what runs in the sandbox next to the editor', () => {
    const html = renderCustomSourcesSection({ sources: [], template: { id: 'starter' } });
    const help = html.indexOf('id="dw-wiz-sandbox-help"');
    expect(help).toBeGreaterThan(-1);
    expect(help).toBeLessThan(html.indexOf('dockwatch-source-editor'));
    for (const text of ['What runs in the sandbox', 'URLSearchParams', 'TextDecoder', 'console', 'dw.host', 'dw.pkg', 'fetch', 'Math.random()', '50 ms']) {
      expect(html).toContain(text);
    }
  });

  it('renders rows with versions, modes and snapshot freshness', () => {
    const html = renderCustomSourcesSection({
      sources: [
        source(),
        source({ id: 'reviewed', name: 'Reviewed', mode: 'review', activeVersion: null }),
        source({ id: 'blocked', name: 'Blocked', mode: 'block', snapshot: { fetchedAt: null, indicators: 0, stale: true } }),
      ],
    });
    expect(html).toContain('my-blocklist');
    expect(html).toContain('#2');
    expect(html).toContain('#3');
    expect(html).toContain('audit');
    expect(html).toContain('review');
    expect(html).toContain('block');
    expect(html).toContain('42 indicators');
    expect(html).toContain('fresh');
    expect(html).toContain('stale');
    expect(html.match(/data-source-row/g) ?? []).toHaveLength(3);
  });

  it('offers to read a newer version before it is activated', () => {
    const newer = renderCustomSourcesSection({ sources: [source({ mode: 'block' })] });
    expect(newer).toContain('data-source-edit="my-blocklist" data-source-version="3"');
    expect(newer).toContain('View #3');
    expect(newer).toContain('data-latest-version="3" data-mode="block"');
    // Without an active version "Edit" already loads the newest one.
    const off = renderCustomSourcesSection({ sources: [source({ activeVersion: null })] });
    expect(off).not.toContain('data-source-version="');
    expect(off).toContain('Activate #3');
    expect(renderCustomSourcesSection({ sources: [source({ activeVersion: 3 })] })).not.toMatch(/View #|Activate #/);
  });

  it('says when the gateway does not fetch the sources', () => {
    expect(renderCustomSourcesSection({ sources: [source()], polling: false })).toContain('does not fetch active sources');
    expect(renderCustomSourcesSection({ sources: [source()], polling: true })).not.toContain('does not fetch active sources');
  });

  it('escapes operator-controlled fields', () => {
    const xss = '<script>alert(1)</script>';
    const html = renderCustomSourcesSection({
      sources: [source({ name: xss, description: '</script><img onerror=1>' }), source({ id: 'other', name: xss })],
    });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img onerror=1>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html.match(/<script>/g) ?? []).toHaveLength(1);
    // The inline wizard script plus the editor bundle tag; nothing from the data.
    expect(html.match(/<script src="\/admin\/sources-editor\.js"[^>]*><\/script>/g) ?? []).toHaveLength(1);
    expect(html.match(/<\/script>/g) ?? []).toHaveLength(2);
  });

  it('ships an executable script that never builds markup from data', () => {
    expect(() => new Function(DOCKWATCH_SOURCES_SCRIPT)).not.toThrow();
    expect(DOCKWATCH_SOURCES_SCRIPT).toContain('/admin/dockwatch/sources');
    expect(DOCKWATCH_SOURCES_SCRIPT).toContain('x-splicedock-csrf');
    expect(DOCKWATCH_SOURCES_SCRIPT).toContain('opaqueredirect');
    expect(DOCKWATCH_SOURCES_SCRIPT).not.toContain('innerHTML');
    expect(DOCKWATCH_SOURCES_SCRIPT).not.toContain('insertAdjacentHTML');
    expect(DOCKWATCH_SOURCES_SCRIPT).not.toContain('document.write');
  });
});

describe('the card of a built-in source', () => {
  const featured = { about: 'An open list.', note: 'Made by the author of Splicedock.', homepage: 'https://miswires.fyi', mentions: [] };
  const card = (over: Partial<CustomSourceSummary> = {}, polling = true): string => {
    const html = renderCustomSourcesSection({ sources: [source({ id: 'miswires', name: 'Miswires', featured, ...over }), source()], polling });
    const found = /<section data-featured-source="miswires"[\s\S]*?<\/section>/.exec(html)?.[0];
    if (!found) throw new Error('no card');
    // First on the page, and not once more in the table.
    expect(html.indexOf(found)).toBe(0);
    expect(html.match(/data-source-row/g)).toHaveLength(1);
    expect(html.slice(found.length)).not.toContain('Miswires');
    return found;
  };

  it('offers a source that is off, and says who is behind it', () => {
    const off = card({ activeVersion: null, latestVersion: 0 });
    expect(off).toContain('role="switch" aria-checked="false" aria-label="Miswires" data-featured-switch="miswires"');
    for (const text of ['Sister project', featured.about, featured.note, 'href="https://miswires.fyi" target="_blank" rel="noopener noreferrer"', 'View definition']) expect(off).toContain(text);
    expect(off).not.toMatch(/data-source-mode|indicators|data-featured-wait|Your skills/);
  });

  it('shows mode, list and skills of a source that is on', () => {
    const on = card({ mode: 'block', snapshot: { fetchedAt: NOW, indicators: 1387, stale: false } });
    for (const text of ['aria-checked="true"', 'data-source-mode="miswires" data-mode="block"', '1,387 indicators', 'fresh', 'Your skills mention nothing that is on the list.']) expect(on).toContain(text);
    expect(card({ snapshot: { fetchedAt: NOW, indicators: 1, stale: true } })).toContain('stale');
    expect(card({ featured: { ...featured, mentions: undefined } })).not.toContain('Your skills');
  });

  it('names what the skills mention, up to five', () => {
    const mentions = Array.from({ length: 7 }, (_, n) => ({ skill: `team/<b>${n}</b>`, value: 'npm:evil-mcp', label: n === 0 ? 'malicious' : 'suspicious' }));
    const html = card({ featured: { ...featured, mentions } });
    expect(html).toContain('On the list and in your skills');
    expect(html.match(/npm:evil-mcp/g)).toHaveLength(5);
    expect(html).toContain('and 2 more');
    expect(html).toContain('team/&lt;b&gt;0&lt;/b&gt;');
    expect(html).not.toContain('<b>');
  });

  it('waits for the list and then for the skills, and says when nothing will come', () => {
    expect(card({ snapshot: { fetchedAt: null, indicators: 0, stale: true } })).toMatch(/data-featured-wait="miswires"[^>]*>Downloading the list…/);
    expect(card({ featured: { ...featured, mentions: null } })).toMatch(/data-featured-wait="miswires"[^>]*>Comparing your skills with the list…/);
    const never = card({ snapshot: { fetchedAt: null, indicators: 0, stale: true } }, false);
    expect(never).toContain('mcp_guard.enabled: true');
    expect(never).not.toContain('data-featured-wait');
  });

  it('counts as a source of the gateway only while it is on', () => {
    const page = (activeVersion: number | null) => renderDockwatchPage(state, undefined, undefined, { sources: [source({ id: 'miswires', featured, activeVersion })] } as CustomSourcesView);
    expect(page(null)).toContain('0 sources');
    expect(page(1)).toContain('1 source');
  });
});

describe('dockwatch page wiring', () => {
  it('places the custom sources section inside the Sources & Wizard tab, and omits it when absent', () => {
    const withNone = renderDockwatchPage(state, undefined, undefined, undefined);
    expect(withNone).not.toContain('Custom sources');
    const withSources = renderDockwatchPage(state, undefined, undefined, { sources: [source()] } as CustomSourcesView);
    expect(withSources).toContain('Feeds &amp; Health');
    expect(withSources).toContain('Sources &amp; Wizard');
    expect(withSources).toContain('Defense Policies');
    expect(withSources).toContain('data-dw-panel="sources"');
    expect(withSources).toContain('Custom sources');
    expect(withSources).toContain('Add Threat Source');
    expect(withSources).toContain('my-blocklist');
  });

  it('renders the section from the wired port, and a fixed note when it throws', async () => {
    const okPort: CustomSourcesPort = {
      list: vi.fn(async () => [source()]),
      get: vi.fn(async () => undefined),
      save: vi.fn(async () => ({ ok: true as const, id: 'x', version: 1 })),
      activate: vi.fn(async () => true),
      deactivate: vi.fn(async () => undefined),
      setFeatured: vi.fn(async () => true),
      setMode: vi.fn(async () => true),
      test: vi.fn(async () => ({ ok: false as const, error: 'nope' })),
      dryRun: vi.fn(async () => ({ ok: false as const, error: 'nope' })),
      template: vi.fn(() => ({ id: 'starter' })),
    };
    const good = Fastify();
    registerWebUiRoutes(good, { expectedToken: 't', dockwatchSources: okPort } as unknown as WebUiOptions);
    const res = await good.inject({ method: 'GET', url: '/admin/dockwatch', headers: { cookie: `${ADMIN_SESSION_COOKIE}=t` } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Custom sources');
    expect(res.body).toContain('my-blocklist');
    await good.close();

    const badPort: CustomSourcesPort = { ...okPort, list: vi.fn(async () => { throw new Error('secret-db-err'); }) };
    const bad = Fastify();
    registerWebUiRoutes(bad, { expectedToken: 't', dockwatchSources: badPort } as unknown as WebUiOptions);
    const broken = await bad.inject({ method: 'GET', url: '/admin/dockwatch', headers: { cookie: `${ADMIN_SESSION_COOKIE}=t` } });
    expect(broken.statusCode).toBe(200);
    expect(broken.body).toContain('Custom sources unavailable');
    expect(broken.body).not.toContain('secret-db-err');
    await bad.close();
  });
});
