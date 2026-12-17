// Shared page chrome for the Splicedock admin UI.
//
// Information architecture:
//   - Overview    (/admin/)           — live verdict, queue, KPIs
//   - Centralize  (/admin/tools, /admin/skills) — tools & skills registry
//   - Guard       (/admin/dockwatch, /admin/approvals, /admin/guard/settings) — security & policies
//   - Audit       (/admin/monitor, /admin/metrics) — activity logs & metrics
//   - Settings    (/admin/config)     — general Splicedock configuration (agent profiles)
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
  "(function(){try{var t=localStorage.getItem('sd-theme');var d=t!=='light';if(d){document.documentElement.classList.add('dark');}var m=document.querySelector('meta[name=\"theme-color\"]');if(m){m.setAttribute('content',d?'#0a0a0a':'#f3f3f3');}}catch(_){}})();";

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

/** Primary 5-section navigation keys plus legacy aliases kept for backward compatibility. */
export type NavKey =
  | 'overview'
  | 'centralize'
  | 'guard'
  | 'audit'
  | 'settings'
  | 'tools'
  | 'skills'
  | 'approvals'
  | 'dockwatch'
  | 'monitor'
  | 'config';

export type SectionKey = 'overview' | 'centralize' | 'guard' | 'audit' | 'settings';

export type SubNavKey =
  | 'tools'
  | 'skills'
  | 'protections'
  | 'approvals'
  | 'automatic'
  | 'guard-settings'
  | 'activity'
  | 'metrics';

function normalizeSection(key?: string): SectionKey | undefined {
  if (!key) return undefined;
  if (key === 'overview') return 'overview';
  if (key === 'centralize' || key === 'tools' || key === 'skills') return 'centralize';
  if (key === 'guard' || key === 'approvals' || key === 'dockwatch') return 'guard';
  if (key === 'audit' || key === 'monitor') return 'audit';
  if (key === 'settings' || key === 'config') return 'settings';
  return undefined;
}

interface NavLink {
  readonly href: string;
  readonly label: string;
  readonly key: SectionKey;
  readonly icon: IconName;
  readonly dividerBefore?: boolean;
}

const NAV_LINKS: ReadonlyArray<NavLink> = [
  { href: '/admin/', label: 'Overview', key: 'overview', icon: 'gauge' },
  { href: '/admin/tools', label: 'Centralize', key: 'centralize', icon: 'boxes' },
  { href: '/admin/dockwatch', label: 'Guard', key: 'guard', icon: 'shieldAlert' },
  { href: '/admin/monitor', label: 'Audit', key: 'audit', icon: 'activity' },
  { href: '/admin/config', label: 'Settings', key: 'settings', icon: 'slidersHorizontal', dividerBefore: true },
];

const NAV_ITEM =
  'flex shrink-0 items-center gap-2.5 min-h-[34px] md:min-h-[42px] rounded-lg px-2.5 md:px-3 py-1 md:py-2 text-[13px] md:text-[14.5px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground';
const NAV_ITEM_ACTIVE =
  'flex shrink-0 items-center gap-2.5 min-h-[34px] md:min-h-[42px] rounded-lg px-2.5 md:px-3 py-1 md:py-2 text-[13px] md:text-[14.5px] font-semibold bg-sidebar-accent text-sidebar-accent-foreground';

function navItem(l: NavLink, active: boolean, pending: number, dockwatchHeld: number): string {
  const guardAlerts = pending + dockwatchHeld;
  const badge =
    l.key === 'guard' && guardAlerts > 0
      ? `<span class="ml-auto rounded-full bg-warning/20 px-2 py-0.5 text-xs font-semibold text-warning" aria-label="${guardAlerts} needing attention">${guardAlerts}</span>`
      : '';
  const current = active ? ' aria-current="page"' : '';
  const divider = l.dividerBefore
    ? '<div class="hidden md:block my-2 border-t border-sidebar-border" aria-hidden="true"></div>'
    : '';
  return `${divider}<a href="${l.href}" class="${active ? NAV_ITEM_ACTIVE : NAV_ITEM}"${current}>${icon(l.icon, 'size-[18px] shrink-0')}<span>${escapeHtml(l.label)}</span>${badge}</a>`;
}

export function NAV(active?: string, pendingCount = 0, dockwatchHeldCount = 0): string {
  const section = normalizeSection(active);
  const links = NAV_LINKS.map((l) => navItem(l, section === l.key, pendingCount, dockwatchHeldCount)).join('');
  return `<a href="#admin-main" class="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-primary focus:px-3 focus:py-1.5 focus:text-primary-foreground">Skip to content</a>
<aside class="w-full max-w-full border-b border-sidebar-border bg-sidebar md:sticky md:top-0 md:flex md:h-screen md:w-[228px] md:shrink-0 md:flex-col md:border-r md:border-b-0">
<div class="flex items-center justify-between gap-2 px-3.5 py-2.5 md:px-4 md:pt-5 md:pb-4">
<a href="/admin/" class="flex items-center gap-2">${BRAND}</a>
<div class="flex items-center gap-1.5 md:hidden">
<span class="inline-flex items-center gap-1.5 rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-semibold text-success"><span class="size-1.5 rounded-full bg-success sd-pulse" aria-hidden="true"></span>Live</span>
<button type="button" data-sd-theme-toggle aria-label="Switch color theme" class="inline-flex size-8 items-center justify-center rounded-lg border border-border text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"><span class="hidden dark:inline-flex">${icon('sun', 'size-4')}</span><span class="inline-flex dark:hidden">${icon('moon', 'size-4')}</span></button>
<form action="/admin/logout" method="post" class="logout-form"><button type="submit" aria-label="Sign out" class="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-secondary hover:text-foreground">${icon('logOut', 'size-3.5')}Sign out</button></form>
</div>
</div>
<nav aria-label="Main" class="flex gap-1 overflow-x-auto px-3 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:flex-1 md:flex-col md:gap-1 md:overflow-y-auto md:px-3 md:pb-4">${links}</nav>
<div class="hidden md:flex md:flex-col md:gap-1.5 border-t border-sidebar-border px-4 py-3.5 text-[13px] text-faint">
<div class="flex items-center gap-2 pb-1"><span class="size-2 rounded-full bg-success sd-pulse" aria-hidden="true"></span><span>Gateway online</span></div>
<button type="button" data-sd-theme-toggle aria-label="Switch color theme" class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"><span class="hidden dark:inline-flex items-center gap-2">${icon('sun', 'size-3.5')}Light theme</span><span class="inline-flex dark:hidden items-center gap-2">${icon('moon', 'size-3.5')}Dark theme</span></button>
<form action="/admin/logout" method="post" class="logout-form"><button type="submit" class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground">${icon('logOut', 'size-3.5')}Sign out</button></form>
</div>
</aside>`;
}

interface SubTabDef {
  readonly key: SubNavKey;
  readonly href: string;
  readonly label: string;
  readonly icon: IconName;
  readonly badge?: number;
  readonly badgeUnit?: string;
}

function sectionSubTabs(
  section: SectionKey | undefined,
  pendingCount: number,
  dockwatchHeldCount: number,
): ReadonlyArray<SubTabDef> {
  if (section === 'centralize') {
    return [
      { key: 'tools', href: '/admin/tools', label: 'Tools', icon: 'boxes' },
      { key: 'skills', href: '/admin/skills', label: 'Skills', icon: 'terminalSquare' },
    ];
  }
  if (section === 'guard') {
    return [
      { key: 'protections', href: '/admin/dockwatch', label: 'Protections', icon: 'shieldAlert', badge: dockwatchHeldCount, badgeUnit: 'held' },
      { key: 'approvals', href: '/admin/approvals', label: 'Approvals', icon: 'shieldCheck', badge: pendingCount, badgeUnit: 'pending' },
      { key: 'automatic', href: '/admin/approvals?status=automatic', label: 'Automatic approvals', icon: 'layers' },
      { key: 'guard-settings', href: '/admin/guard/settings', label: 'Guard settings', icon: 'slidersHorizontal' },
    ];
  }
  if (section === 'audit') {
    return [
      { key: 'activity', href: '/admin/monitor', label: 'Activity & Logs', icon: 'activity' },
      { key: 'metrics', href: '/admin/metrics', label: 'Metrics', icon: 'gauge' },
    ];
  }
  return [];
}

function defaultSubKey(navKey?: string): SubNavKey | undefined {
  if (navKey === 'tools' || navKey === 'centralize') return 'tools';
  if (navKey === 'skills') return 'skills';
  if (navKey === 'dockwatch' || navKey === 'guard') return 'protections';
  if (navKey === 'approvals') return 'approvals';
  if (navKey === 'monitor' || navKey === 'audit') return 'activity';
  return undefined;
}

function renderSectionTabs(
  section: SectionKey | undefined,
  subKey: SubNavKey | undefined,
  pendingCount: number,
  dockwatchHeldCount: number,
): string {
  const tabs = sectionSubTabs(section, pendingCount, dockwatchHeldCount);
  if (tabs.length === 0) return '';
  const items = tabs
    .map((t) => {
      const active = t.key === subKey;
      const cls = active
        ? 'border-primary/35 bg-accent text-accent-foreground font-semibold'
        : 'border-transparent text-muted-foreground hover:bg-secondary hover:text-foreground';
      const badgeAria = t.badgeUnit ? ` aria-label="${t.badge} ${t.badgeUnit}"` : '';
      const badge =
        t.badge && t.badge > 0
          ? `<span class="rounded-full ${active ? 'bg-background/70 text-foreground' : 'bg-warning/20 text-warning'} px-1.5 py-px font-mono text-[11px] font-semibold"${badgeAria}>${t.badge}</span>`
          : '';
      return `<a href="${t.href}"${active ? ' aria-current="page"' : ''} class="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[13.5px] font-medium transition-colors ${cls}">${icon(t.icon, 'size-3.5 shrink-0')}<span>${escapeHtml(t.label)}</span>${badge}</a>`;
    })
    .join('');
  return `<nav aria-label="Section navigation" class="mb-4 sm:mb-5 flex items-center gap-1 overflow-x-auto rounded-full border border-border bg-secondary p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">${items}</nav>`;
}

/** Render a full page: HEAD + optional sidebar NAV + optional section subtabs + <main>body</main> + FOOT. */
export function renderPage(opts: {
  title: string;
  navKey?: string;
  subKey?: SubNavKey;
  body: string;
  status?: number;
  pendingCount?: number;
  dockwatchHeldCount?: number;
}): string {
  const hasNav = opts.navKey !== undefined;
  const pending = opts.pendingCount ?? 0;
  const held = opts.dockwatchHeldCount ?? 0;
  const nav = hasNav ? NAV(opts.navKey, pending, held) : '';
  const section = normalizeSection(opts.navKey);
  const resolvedSub = opts.subKey ?? defaultSubKey(opts.navKey);
  const subTabs = hasNav ? renderSectionTabs(section, resolvedSub, pending, held) : '';
  const shellCls = hasNav ? 'min-h-screen w-full overflow-x-clip md:flex' : 'min-h-screen w-full overflow-x-clip';
  return `${HEAD(opts.title)}<div class="${shellCls}">${nav}
<main id="admin-main" tabindex="-1" class="relative isolate min-w-0 w-full flex-1 px-3.5 py-4 sm:px-8 sm:py-8 focus:outline-none">
<div aria-hidden="true" class="sd-ascii-layer"><canvas id="sd-ascii-bg" class="sd-ascii-canvas"></canvas></div>
<div class="relative z-10 mx-auto w-full max-w-[1080px]">${subTabs}${opts.body}</div>
</main></div>
${FOOT}`;
}
