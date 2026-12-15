// Server-rendered ports of the redesign's UI primitives (components/sd/ui.tsx).
//
// Every Tailwind class below is a literal string so the Tailwind CLI can see
// it when it scans this directory (see admin.input.css). Never build class
// names by concatenating fragments; add a lookup-map entry instead.

import { escapeHtml } from './components.js';

// ---------------------------------------------------------------------------
// Icons (lucide 1.88, inlined as SVG so the admin needs no icon runtime).

const ICON_PATHS = {
  gauge: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
  boxes:
    '<path d="M2.97 12.92A2 2 0 0 0 2 14.63v3.24a2 2 0 0 0 .97 1.71l3 1.8a2 2 0 0 0 2.06 0L12 19v-5.5l-5-3z"/><path d="m7 16.5-4.74-2.85"/><path d="m7 16.5 5-3"/><path d="M7 16.5v5.17"/><path d="M12 13.5V19l3.97 2.38a2 2 0 0 0 2.06 0l3-1.8a2 2 0 0 0 .97-1.71v-3.24a2 2 0 0 0-.97-1.71L17 10.5z"/><path d="m17 16.5-5-3"/><path d="m17 16.5 4.74-2.85"/><path d="M17 16.5v5.17"/><path d="M7.97 4.42A2 2 0 0 0 7 6.13v4.37l5 3 5-3V6.13a2 2 0 0 0-.97-1.71l-3-1.8a2 2 0 0 0-2.06 0z"/><path d="M12 8 7.26 5.15"/><path d="m12 8 4.74-2.85"/><path d="M12 13.5V8"/>',
  activity:
    '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
  shieldCheck:
    '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  slidersHorizontal:
    '<path d="M10 5H3"/><path d="M12 19H3"/><path d="M14 3v4"/><path d="M16 17v4"/><path d="M21 12h-9"/><path d="M21 19h-5"/><path d="M21 5h-7"/><path d="M8 10v4"/><path d="M8 12H3"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  search: '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>',
  chevronLeft: '<path d="m15 18-6-6 6-6"/>',
  download: '<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>',
  trash2:
    '<path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  expand:
    '<path d="m15 15 6 6"/><path d="m15 9 6-6"/><path d="M21 16v5h-5"/><path d="M21 8V3h-5"/><path d="M3 16v5h5"/><path d="m3 21 6-6"/><path d="M3 8V3h5"/><path d="M9 9 3 3"/>',
  keyRound:
    '<path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/>',
  pause: '<rect x="14" y="3" width="5" height="18" rx="1"/><rect x="5" y="3" width="5" height="18" rx="1"/>',
  play: '<path d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"/>',
  arrowRight: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  helpCircle: '<circle cx="12" cy="12" r="10"/><path d="M9 9.5a3 2.5 0 0 1 6 0c0 2-2 2-3 3.5"/><path d="M12 17h.01"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  network:
    '<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"/><path d="M12 12V8"/>',
  terminal: '<path d="M12 19h8"/><path d="m4 17 6-6-6-6"/>',
  terminalSquare: '<path d="m7 11 2-2-2-2"/><path d="M11 13h4"/><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/>',
  logOut: '<path d="m16 17 5-5-5-5"/><path d="M21 12H9"/><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  folderUp:
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="M12 10v6"/><path d="m9 13 3-3 3 3"/>',
  refreshCw:
    '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  shieldAlert:
    '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  shield:
    '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  layers:
    '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
  lock:
    '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  alertTriangle:
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  code2: '<path d="m18 16 4-4-4-4"/><path d="m6 8-4 4 4 4"/><path d="m14.5 4-5 16"/>',
  flaskConical:
    '<path d="M10 2v7.527a2 2 0 0 1-.211.896L4.72 20.55a1 1 0 0 0 .9 1.45h12.76a1 1 0 0 0 .9-1.45l-5.069-10.127A2 2 0 0 1 14 9.527V2"/><path d="M8.5 2h7"/><path d="M7 16.5h10"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
} as const;

export type IconName = keyof typeof ICON_PATHS;

/** Inline lucide icon. `cls` must be a literal Tailwind class list (default size-3.5). */
export function icon(name: IconName, cls = 'size-3.5'): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="${cls}" aria-hidden="true">${ICON_PATHS[name]}</svg>`;
}

// ---------------------------------------------------------------------------
// Primitives

export function mark(): string {
  return '<img src="/admin/brand/splicedock-mark.svg" width="28" height="28" alt="" class="size-7 sm:size-8 rounded-lg border border-border">';
}

/** Rounded card section with a clean sentence-case header. `title` and `action` are raw HTML. */
export function panel(opts: { title?: string; action?: string; body: string; cls?: string; bodyCls?: string }): string {
  const header = opts.title
    ? `<header class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-2.5 sm:px-5 sm:py-3.5">
<h2 class="min-w-0 truncate text-[15px] sm:text-[17px] font-semibold text-foreground">${opts.title}</h2>${opts.action ?? ''}
</header>`
    : '';
  return `<section class="sd-card min-w-0${opts.cls ? ` ${opts.cls}` : ''}">${header}<div class="${opts.bodyCls ?? 'p-3.5 sm:p-5'}">${opts.body}</div></section>`;
}

const TAG_STYLE: Readonly<Record<string, { readonly cls: string; readonly dot?: string }>> = {
  allow: { cls: 'bg-success/15 text-success border-success/30', dot: 'bg-success' },
  deny: { cls: 'bg-destructive/15 text-destructive border-destructive/30', dot: 'bg-destructive' },
  approval: { cls: 'bg-warning/15 text-warning border-warning/30', dot: 'bg-warning' },
  pending: { cls: 'bg-warning/15 text-warning border-warning/30', dot: 'bg-warning' },
  approved: { cls: 'bg-success/15 text-success border-success/30', dot: 'bg-success' },
  consumed: { cls: 'bg-success/15 text-success border-success/30', dot: 'bg-success' },
  rejected: { cls: 'bg-destructive/15 text-destructive border-destructive/30', dot: 'bg-destructive' },
  failed: { cls: 'bg-destructive/15 text-destructive border-destructive/30', dot: 'bg-destructive' },
  reserved: { cls: 'bg-warning/15 text-warning border-warning/30', dot: 'bg-warning' },
  expired: { cls: 'bg-secondary text-faint border-border', dot: 'bg-faint' },
  healthy: { cls: 'bg-success/15 text-success border-success/30', dot: 'bg-success' },
  degraded: { cls: 'bg-warning/15 text-warning border-warning/30', dot: 'bg-warning' },
  down: { cls: 'bg-destructive/15 text-destructive border-destructive/30', dot: 'bg-destructive' },
  bundled: { cls: 'bg-accent text-accent-foreground border-primary/25' },
  custom: { cls: 'bg-info/15 text-info border-info/30', dot: 'bg-info' },
  audit: { cls: 'bg-info/15 text-info border-info/30', dot: 'bg-info' },
  review: { cls: 'bg-warning/15 text-warning border-warning/30', dot: 'bg-warning' },
  block: { cls: 'bg-destructive/15 text-destructive border-destructive/30', dot: 'bg-destructive' },
  malicious: { cls: 'bg-destructive/15 text-destructive border-destructive/30', dot: 'bg-destructive' },
  suspicious: { cls: 'bg-warning/15 text-warning border-warning/30', dot: 'bg-warning' },
  informational: { cls: 'bg-info/15 text-info border-info/30', dot: 'bg-info' },
  held: { cls: 'bg-warning/15 text-warning border-warning/30', dot: 'bg-warning' },
  enforce: { cls: 'bg-destructive/15 text-destructive border-destructive/30', dot: 'bg-destructive' },
  observe: { cls: 'bg-warning/15 text-warning border-warning/30', dot: 'bg-warning' },
  off: { cls: 'bg-secondary text-faint border-border', dot: 'bg-faint' },
};
const TAG_DEFAULT = { cls: 'bg-secondary text-muted-foreground border-border' };

/** Rounded status pill with dot + word + color. `value` selects the tone; `label` (escaped) defaults to value. */
export function tag(value: string, label?: string): string {
  const entry = TAG_STYLE[value] ?? TAG_DEFAULT;
  const dot = entry.dot ? `<span aria-hidden="true" class="size-1.5 rounded-full ${entry.dot}"></span>` : '';
  return `<span class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[12.5px] font-semibold leading-snug ${entry.cls}">${dot}${escapeHtml(label ?? value)}</span>`;
}

/** Same as tag() but with raw-HTML content (e.g. an icon + text). */
export function tagHtml(value: string, inner: string): string {
  const entry = TAG_STYLE[value] ?? TAG_DEFAULT;
  return `<span class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[12.5px] font-semibold leading-snug ${entry.cls}">${inner}</span>`;
}

export type KpiTone = 'deny' | 'warn' | undefined;
const KPI_TONE = { deny: ' text-destructive', warn: ' text-warning' } as const;

/** `mono` renders the value as a truncated mono string (hostnames, ids) instead of a big number. */
export function kpi(opts: { label: string; value: string | number; hint?: string; tone?: KpiTone; mono?: boolean }): string {
  const tone = opts.tone ? KPI_TONE[opts.tone] : '';
  const hint = opts.hint ? `<div class="mt-0.5 truncate text-xs text-faint">${escapeHtml(opts.hint)}</div>` : '';
  const text = escapeHtml(String(opts.value));
  const value = opts.mono
    ? `<div class="mt-1 truncate font-mono text-sm sm:text-base font-semibold${tone}" title="${text}">${text}</div>`
    : `<div class="mt-0.5 text-[22px] sm:text-[26px] font-bold leading-tight tabular-nums${tone}">${text}</div>`;
  return `<div class="sd-card min-w-0 p-3 sm:p-4">
<div class="truncate text-xs sm:text-[13px] font-medium text-muted-foreground">${escapeHtml(opts.label)}</div>
${value}${hint}
</div>`;
}

export type BtnVariant = 'primary' | 'outline' | 'ghost' | 'danger';
const BTN_BASE =
  'inline-flex min-h-[36px] sm:min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-3.5 sm:px-4 py-1.5 text-[13.5px] sm:text-sm font-semibold transition-colors disabled:pointer-events-none disabled:opacity-40';
const BTN_COMPACT =
  'inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 sm:px-3 text-[12.5px] sm:text-[13px] font-semibold transition-colors disabled:pointer-events-none disabled:opacity-40';
const BTN_VARIANT: Readonly<Record<BtnVariant, string>> = {
  primary: 'bg-primary text-primary-foreground hover:bg-primary/85',
  outline: 'border border-border-strong text-foreground hover:bg-secondary',
  ghost: 'hover:bg-secondary text-muted-foreground hover:text-foreground',
  danger: 'border border-destructive/70 text-destructive hover:bg-destructive/10',
};

/** Class list for a button or button-styled link. */
export function btnCls(variant: BtnVariant = 'primary', compact = false): string {
  return `${compact ? BTN_COMPACT : BTN_BASE} ${BTN_VARIANT[variant]}`;
}

/** `<button>`; `inner` is raw HTML, `attrs` raw attribute text (escape values yourself). */
export function btn(
  inner: string,
  opts: { variant?: BtnVariant; attrs?: string; type?: 'button' | 'submit'; compact?: boolean } = {},
): string {
  return `<button type="${opts.type ?? 'button'}" class="${btnCls(opts.variant, opts.compact)}"${opts.attrs ? ` ${opts.attrs}` : ''}>${inner}</button>`;
}

/** Link styled as a button. `href` is escaped, `inner` is raw HTML. */
export function linkBtn(href: string, inner: string, variant: BtnVariant = 'primary', attrs?: string): string {
  const extra = attrs ? ` ${attrs}` : '';
  return `<a href="${escapeHtml(href)}" class="${btnCls(variant)}"${extra}>${inner}</a>`;
}

export const FIELD =
  'w-full rounded-lg border border-input bg-background px-3 py-2 text-sm placeholder:text-faint focus-visible:outline-2';

/** Page title block. `action` is raw HTML. */
export function pageHead(title: string, sub?: string, action?: string): string {
  const subHtml = sub ? `<p class="mt-1 text-sm sm:text-[15px] text-muted-foreground">${escapeHtml(sub)}</p>` : '';
  return `<div class="mb-4 sm:mb-6 flex flex-col items-start gap-2.5 sm:flex-row sm:items-end sm:justify-between">
<div class="min-w-0"><h1 class="text-2xl sm:text-[30px] font-bold leading-tight tracking-tight">${escapeHtml(title)}</h1>${subHtml}</div>${action ?? ''}
</div>`;
}

/** Bar sparkline. Heights are inline styles (data, not classes). */
export function sparkline(values: ReadonlyArray<number>, label?: string): string {
  const max = Math.max(1, ...values);
  const bars = values
    .map((v) => `<div class="flex-1 bg-primary/70" style="height:${Math.max(4, (v / max) * 100).toFixed(1)}%"></div>`)
    .join('');
  const aria = label ? `role="img" aria-label="${escapeHtml(label)}"` : 'aria-hidden="true"';
  return `<div class="flex h-16 items-end gap-px" ${aria}>${bars}</div>`;
}

/** Small help button with a hover/focus tooltip (CSS only). `content` is raw HTML. */
export function infoHint(label: string, content: string): string {
  return `<span class="group relative inline-flex">
<button type="button" aria-label="${escapeHtml(label)}" class="inline-flex size-4 shrink-0 cursor-help items-center justify-center border border-border-strong text-faint transition-colors hover:border-primary hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">${icon('helpCircle', 'size-3')}</button>
<span role="tooltip" class="pointer-events-none invisible absolute bottom-full left-1/2 z-50 mb-2 w-max max-w-[22rem] -translate-x-1/2 border border-border-strong bg-popover p-2.5 text-left font-sans text-xs normal-case leading-relaxed tracking-normal text-muted-foreground opacity-0 shadow-hard transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100">${content}</span>
</span>`;
}

export function strongConsentHint(): string {
  return infoHint(
    'What is strong consent?',
    `<span class="block font-mono text-[11px] uppercase tracking-wider text-foreground">Strong consent</span>
<span class="mt-1 block">The approval must be confirmed with a WebAuthn hardware security key — clicking Approve is not enough.</span>
<span class="mt-1.5 block">Turn it on per tool with <code class="font-mono text-primary">require_strong: true</code> on that tool's policy entry, and route the call to approval (e.g. <code class="font-mono text-primary">approval_subcommand_paths</code>).</span>
<span class="mt-1.5 block">Enrol a key once at <code class="font-mono text-primary">/api/v1/webauthn/enroll</code>; a pending request is then confirmed on its consent link.</span>`,
  );
}

/** HH:MM:SS (UTC) for an epoch-ms or ISO timestamp; '' when unparseable. */
export function clock(ts: number | string): string {
  const n = typeof ts === 'number' ? ts : Date.parse(ts);
  if (!Number.isFinite(n)) return '';
  return new Date(n).toISOString().slice(11, 19);
}

/** Small text link used in panel headers ("Open monitor", "All approvals"). */
export function panelLink(href: string, label: string): string {
  return `<a href="${escapeHtml(href)}" class="text-[13px] font-medium text-primary hover:underline">${escapeHtml(label)}</a>`;
}
