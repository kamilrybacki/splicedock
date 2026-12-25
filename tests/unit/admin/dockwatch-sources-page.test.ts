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
