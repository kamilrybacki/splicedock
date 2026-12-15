// Shared page chrome for the Splicedock admin UI (port of the redesign's Shell).
//
// Styling comes from the compiled Tailwind sheet in admin-css.generated.ts
// (source: admin.input.css, rebuild with `npm run css:build`).

import { escapeHtml } from './components.js';
import { SHARED_SCRIPTS } from './scripts.js';
import { THEME_COLOR } from './pwa.js';
import { ADMIN_CSS } from './admin-css.generated.js';
import { DIALOG_SCRIPT, DIALOG_STYLES } from './dialog-assets.js';
import { LEGACY_STYLES } from './legacy-styles.js';
import { icon, mark, type IconName } from './ui.js';

/** Brand lockup (mark + wordmark), used by the shell header and the login page. */
export const BRAND = `<span class="flex items-center gap-2.5">${mark()}<span class="font-mono text-sm font-bold uppercase tracking-widest">SpliceDock</span></span>`;

export function HEAD(title: string): string {
  return `<!doctype html>
<html lang="en" class="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
<meta name="theme-color" content="${THEME_COLOR}" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
<meta name="apple-mobile-web-app-title" content="Approvals" />
<link rel="manifest" href="/admin/manifest.webmanifest" crossorigin="use-credentials" />
<link rel="icon" type="image/svg+xml" href="/admin/brand/splicedock-mark.svg" />
<link rel="apple-touch-icon" href="/admin/icon-180.png" />
<title>${escapeHtml(title)} · Splicedock</title>
<script src="https://unpkg.com/alpinejs@3.14.9/dist/cdn.min.js" integrity="sha384-9Ax3MmS9AClxJyd5/zafcXXjxmwFhZCdsT6HJoJjarvCaAkJlk5QDzjLJm+Wdx5F" crossorigin="anonymous" defer></script>
<style>${ADMIN_CSS}${LEGACY_STYLES}${DIALOG_STYLES}</style>
<script>${DIALOG_SCRIPT}</script>
<script>${SHARED_SCRIPTS}</script>
</head><body>`;
}

export const FOOT = `</body></html>`;

export type NavKey = 'overview' | 'tools' | 'monitor' | 'approvals' | 'skills' | 'dockwatch' | 'config';

interface NavLink {
  readonly href: string;
  readonly label: string;
  readonly key: NavKey;
  readonly icon: IconName;
}

const NAV_LINKS: ReadonlyArray<NavLink> = [
  { href: '/admin/', label: 'overview', key: 'overview', icon: 'gauge' },
  { href: '/admin/tools', label: 'tools', key: 'tools', icon: 'boxes' },
  { href: '/admin/monitor', label: 'monitor', key: 'monitor', icon: 'activity' },
  { href: '/admin/approvals', label: 'approvals', key: 'approvals', icon: 'shieldCheck' },
  { href: '/admin/skills', label: 'skills', key: 'skills', icon: 'terminalSquare' },
  { href: '/admin/dockwatch', label: 'dockwatch', key: 'dockwatch', icon: 'shieldAlert' },
  { href: '/admin/config', label: 'config', key: 'config', icon: 'slidersHorizontal' },
];

const NAV_ITEM =
  'flex shrink-0 items-center gap-1.5 px-2.5 py-1.5 font-mono text-xs uppercase text-muted-foreground hover:bg-secondary hover:text-foreground';
const NAV_ITEM_ACTIVE = 'flex shrink-0 items-center gap-1.5 px-2.5 py-1.5 font-mono text-xs uppercase bg-primary text-primary-foreground';

function navItem(l: NavLink, active: boolean, pending: number, dockwatchHeld: number): string {
  const badge =
    l.key === 'approvals' && pending > 0
      ? `<span class="bg-warning px-1 text-[10px] text-primary-foreground" aria-label="${pending} pending">${pending}</span>`
      : l.key === 'dockwatch' && dockwatchHeld > 0
        ? `<span class="bg-warning px-1 text-[10px] text-primary-foreground" aria-label="${dockwatchHeld} held">${dockwatchHeld} held</span>`
        : '';
  const current = active ? ' aria-current="page"' : '';
  return `<a href="${l.href}" class="${active ? NAV_ITEM_ACTIVE : NAV_ITEM}"${current}>${icon(l.icon)}${escapeHtml(l.label)}${badge}</a>`;
}

export function NAV(active?: string, pendingCount = 0, dockwatchHeldCount = 0): string {
  const links = NAV_LINKS.map((l) => navItem(l, active === l.key, pendingCount, dockwatchHeldCount)).join('');
  return `<a href="#admin-main" class="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:bg-primary focus:px-3 focus:py-1 focus:text-primary-foreground">Skip to content</a>
<header class="sticky top-0 z-40 border-b border-border bg-background/95 backdrop-blur">
<div class="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
<a href="/admin/" class="flex items-center gap-2.5">${BRAND}</a>
<nav aria-label="Main" class="order-3 flex w-full gap-1 overflow-x-auto md:order-none md:w-auto">${links}</nav>
<div class="ml-auto flex items-center gap-3 font-mono text-[11px] uppercase text-faint">
<span class="hidden items-center gap-1.5 sm:flex"><span class="size-2 bg-success sd-pulse"></span>gateway live</span>
<form action="/admin/logout" method="post" class="logout-form"><button type="submit" class="flex items-center gap-1.5 px-2 py-1 uppercase hover:bg-secondary hover:text-foreground">${icon('logOut', 'size-3')}logout</button></form>
</div>
</div>
</header>`;
}

/** Render a full page: HEAD + optional NAV + <main>body</main> + FOOT. */
export function renderPage(opts: {
  title: string;
  navKey?: string;
  body: string;
  status?: number;
  pendingCount?: number;
  dockwatchHeldCount?: number;
}): string {
  const nav = opts.navKey !== undefined ? NAV(opts.navKey, opts.pendingCount ?? 0, opts.dockwatchHeldCount ?? 0) : '';
  return `${HEAD(opts.title)}<div class="min-h-screen">${nav}
<main id="admin-main" tabindex="-1" class="mx-auto max-w-[1200px] px-[clamp(1rem,3vw,1.8rem)] py-8 focus:outline-none">
${opts.body}
</main></div>
${FOOT}`;
}
