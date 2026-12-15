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

/** Brand lockup (mark + wordmark), used by the shell sidebar and the login page. */
export const BRAND = `<span class="flex items-center gap-2">${mark()}<span class="text-base sm:text-lg font-bold tracking-tight text-foreground">Splicedock</span></span>`;

const THEME_BOOT_SCRIPT =
  "(function(){try{var t=localStorage.getItem('sd-theme');var d=t==='dark'||(!t&&window.matchMedia&&window.matchMedia('(prefers-color-scheme:dark)').matches);if(d){document.documentElement.classList.add('dark');}var m=document.querySelector('meta[name=\"theme-color\"]');if(m){m.setAttribute('content',d?'#0d0d0d':'#f2f2f2');}}catch(_){}})();";

export function HEAD(title: string): string {
  return `<!doctype html>
<html lang="en">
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
<script>${THEME_BOOT_SCRIPT}</script>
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
  readonly group?: string;
}

const NAV_LINKS: ReadonlyArray<NavLink> = [
  { href: '/admin/', label: 'Home', key: 'overview', icon: 'gauge' },
  { href: '/admin/monitor', label: 'Activity', key: 'monitor', icon: 'activity', group: 'Monitor' },
  { href: '/admin/approvals', label: 'Approvals', key: 'approvals', icon: 'shieldCheck' },
  { href: '/admin/dockwatch', label: 'Protections', key: 'dockwatch', icon: 'shieldAlert', group: 'Protect' },
  { href: '/admin/tools', label: 'Tools', key: 'tools', icon: 'boxes', group: 'Manage' },
  { href: '/admin/skills', label: 'Skills', key: 'skills', icon: 'terminalSquare' },
  { href: '/admin/config', label: 'Settings', key: 'config', icon: 'slidersHorizontal' },
];

const NAV_ITEM =
  'flex shrink-0 items-center gap-2 min-h-[34px] md:min-h-[40px] rounded-lg px-2.5 md:px-3 py-1 md:py-1.5 text-[13px] md:text-[14.5px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground';
const NAV_ITEM_ACTIVE =
  'flex shrink-0 items-center gap-2 min-h-[34px] md:min-h-[40px] rounded-lg px-2.5 md:px-3 py-1 md:py-1.5 text-[13px] md:text-[14.5px] font-semibold bg-sidebar-accent text-sidebar-accent-foreground';

function navItem(l: NavLink, active: boolean, pending: number, dockwatchHeld: number): string {
  const badge =
    l.key === 'approvals' && pending > 0
      ? `<span class="ml-auto rounded-full bg-warning/20 px-2 py-0.5 text-xs font-semibold text-warning" aria-label="${pending} pending">${pending}</span>`
      : l.key === 'dockwatch' && dockwatchHeld > 0
        ? `<span class="ml-auto rounded-full bg-warning/20 px-2 py-0.5 text-xs font-semibold text-warning" aria-label="${dockwatchHeld} held">${dockwatchHeld}</span>`
        : '';
  const current = active ? ' aria-current="page"' : '';
  const groupHeading = l.group
    ? `<div class="hidden md:block px-3 pt-3.5 pb-1 text-xs font-medium text-faint">${escapeHtml(l.group)}</div>`
    : '';
  return `${groupHeading}<a href="${l.href}" class="${active ? NAV_ITEM_ACTIVE : NAV_ITEM}"${current}>${icon(l.icon, 'size-[18px] shrink-0')}<span>${escapeHtml(l.label)}</span>${badge}</a>`;
}

export function NAV(active?: string, pendingCount = 0, dockwatchHeldCount = 0): string {
  const links = NAV_LINKS.map((l) => navItem(l, active === l.key, pendingCount, dockwatchHeldCount)).join('');
  return `<a href="#admin-main" class="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-primary focus:px-3 focus:py-1.5 focus:text-primary-foreground">Skip to content</a>
<aside class="w-full max-w-full border-b border-sidebar-border bg-sidebar md:sticky md:top-0 md:flex md:h-screen md:w-[228px] md:shrink-0 md:flex-col md:border-r md:border-b-0">
<div class="flex items-center justify-between gap-2 px-3.5 py-2.5 md:px-4 md:pt-5 md:pb-4">
<a href="/admin/" class="flex items-center gap-2">${BRAND}</a>
<div class="flex items-center gap-1.5 md:hidden">
<span class="inline-flex items-center gap-1.5 rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-semibold text-success"><span class="size-1.5 rounded-full bg-success sd-pulse" aria-hidden="true"></span>Live</span>
<button type="button" data-sd-theme-toggle aria-label="Switch color theme" class="inline-flex size-8 items-center justify-center rounded-lg border border-border text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"><span class="hidden dark:inline-flex">${icon('sun', 'size-4')}</span><span class="inline-flex dark:hidden">${icon('moon', 'size-4')}</span></button>
<form action="/admin/logout" method="post" class="logout-form"><button type="submit" class="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-secondary hover:text-foreground">${icon('logOut', 'size-3.5')}Sign out</button></form>
</div>
</div>
<nav aria-label="Main" class="flex gap-1 overflow-x-auto px-3 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:flex-1 md:flex-col md:gap-0.5 md:overflow-y-auto md:px-3 md:pb-4">${links}</nav>
<div class="hidden md:flex md:flex-col md:gap-1.5 border-t border-sidebar-border px-4 py-3.5 text-[13px] text-faint">
<div class="flex items-center gap-2 pb-1"><span class="size-2 rounded-full bg-success sd-pulse" aria-hidden="true"></span><span>Gateway online</span></div>
<button type="button" data-sd-theme-toggle aria-label="Switch color theme" class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"><span class="hidden dark:inline-flex items-center gap-2">${icon('sun', 'size-3.5')}Light theme</span><span class="inline-flex dark:hidden items-center gap-2">${icon('moon', 'size-3.5')}Dark theme</span></button>
<form action="/admin/logout" method="post" class="logout-form"><button type="submit" class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground">${icon('logOut', 'size-3.5')}Sign out</button></form>
</div>
</aside>`;
}

/** Render a full page: HEAD + optional sidebar NAV + <main>body</main> + FOOT. */
export function renderPage(opts: {
  title: string;
  navKey?: string;
  body: string;
  status?: number;
  pendingCount?: number;
  dockwatchHeldCount?: number;
}): string {
  const hasNav = opts.navKey !== undefined;
  const nav = hasNav ? NAV(opts.navKey, opts.pendingCount ?? 0, opts.dockwatchHeldCount ?? 0) : '';
  const shellCls = hasNav ? 'min-h-screen w-full overflow-x-clip md:flex' : 'min-h-screen w-full overflow-x-clip';
  return `${HEAD(opts.title)}<div class="${shellCls}">${nav}
<main id="admin-main" tabindex="-1" class="min-w-0 w-full flex-1 px-3.5 py-4 sm:px-8 sm:py-8 focus:outline-none">
<div class="mx-auto w-full max-w-[1080px]">${opts.body}</div>
</main></div>
${FOOT}`;
}
