// The card of a threat source that ships with the gateway (ADR 0020), at the top of "Sources & Wizard".
// The page recommends that source, so the card says who is behind it and what switching it on does.

import { escapeHtml } from '../components.js';
import type { CustomSourceSummary, FeaturedSourceInfo } from '../types.js';
import { btn, btnCls, icon, tag } from '../ui.js';

/** How many skills the card names before it only counts the rest. */
const MAX_MENTIONS = 5;

/** The marks of the projects, by source id. Miswires: a wire that meets a ring instead of a contact. */
const MARKS: Readonly<Record<string, string>> = {
  miswires: '<svg viewBox="0 0 32 32" class="size-6" fill="none" stroke="currentColor" stroke-width="3"><path d="M0 16h9M23 16h9"/><circle cx="16" cy="16" r="7" class="text-primary"/></svg>',
};

const SWITCH =
  'inline-flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-full border px-3.5 text-[13px] font-semibold transition-colors disabled:pointer-events-none disabled:opacity-40';
const SWITCH_ON = 'border-success/40 bg-success/15 text-success hover:border-success';
const SWITCH_OFF = 'border-border-strong bg-background text-foreground hover:border-foreground/50';

function switchButton(s: CustomSourceSummary, on: boolean): string {
  return `<button type="button" role="switch" aria-checked="${on}" aria-label="${escapeHtml(s.name)}" data-featured-switch="${escapeHtml(s.id)}" data-mode="${s.mode}" class="${SWITCH} ${on ? SWITCH_ON : SWITCH_OFF}"><span class="size-2 rounded-full ${on ? 'bg-success' : 'bg-faint'}" aria-hidden="true"></span>${on ? 'On' : 'Off'}</button>`;
}

/** Text for a state that ends by itself: the page looks again, and says `late` when it takes too long. */
function wait(id: string, text: string, late: string): string {
  return `<span data-featured-wait="${escapeHtml(id)}" data-late="${escapeHtml(late)}" role="status" class="text-sm text-muted-foreground">${escapeHtml(text)}</span>`;
}

function mentions(id: string, info: FeaturedSourceInfo): string {
  if (info.mentions === undefined) return '';
  if (info.mentions === null) return `<p class="mt-3">${wait(id, 'Comparing your skills with the list…', 'Your skills have not been compared with the list. Check in Guard settings whether Dockwatch enforcement is on.')}</p>`;
  if (info.mentions.length === 0) return '<p class="mt-3 text-sm text-muted-foreground">Your skills mention nothing that is on the list.</p>';
  const rows = info.mentions.slice(0, MAX_MENTIONS).map((m) =>
    `<li class="flex flex-wrap items-center gap-x-2 gap-y-1"><span class="break-all font-mono text-xs font-semibold text-foreground">${escapeHtml(m.skill)}</span><span class="text-xs text-faint">mentions</span><span class="break-all font-mono text-xs text-foreground">${escapeHtml(m.value)}</span>${tag(m.label)}</li>`);
  const more = info.mentions.length - rows.length;
  return `<div class="mt-3 rounded-lg border border-warning/50 bg-background p-3"><p class="text-sm font-semibold text-foreground">On the list and in your skills</p><ul class="mt-2 space-y-2">${rows.join('')}</ul>${more > 0 ? `<p class="mt-2 text-xs text-faint">and ${more} more</p>` : ''}</div>`;
}

function status(s: CustomSourceSummary, info: FeaturedSourceInfo, polling: boolean, modeSelect: string): string {
  if (!polling) {
    return '<p class="mt-3 rounded-lg border border-warning/60 p-3 text-sm text-warning">This gateway does not download it yet. Set <code>mcp_guard.enabled: true</code> in the configuration and restart the gateway.</p>';
  }
  if (s.snapshot?.fetchedAt == null) {
    const list = wait(s.id, 'Downloading the list…', 'The list has not arrived yet. Look at the event log under Feeds & Health, and check in Guard settings whether Dockwatch feed refresh is on.');
    return `<div class="mt-3 flex flex-wrap items-center gap-2.5">${modeSelect}${list}</div>`;
  }
  const { indicators, stale } = s.snapshot;
  const list = `${stale ? tag('degraded', 'stale') : tag('healthy', 'fresh')}<span class="font-mono text-xs text-muted-foreground">${escapeHtml(indicators.toLocaleString('en'))} indicators</span>`;
  return `<div class="mt-3 flex flex-wrap items-center gap-2.5">${modeSelect}${list}</div>${mentions(s.id, info)}`;
}

/** One card per featured source; '' when the gateway has none. */
export function renderFeaturedSources(
  sources: readonly CustomSourceSummary[],
  polling: boolean,
  modeSelect: (s: CustomSourceSummary) => string,
): string {
  return sources.map((s) => {
    const info = s.featured;
    if (info === undefined) return '';
    const id = escapeHtml(s.id);
    const on = s.activeVersion !== null;
    return `<section data-featured-source="${id}" aria-labelledby="dw-featured-${id}" class="mb-4 min-w-0 rounded-xl border border-primary/50 bg-accent/35 p-4 sm:p-5">
<div class="flex items-center gap-3">
<span aria-hidden="true" class="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border-strong bg-background text-foreground">${MARKS[s.id] ?? icon('shield', 'size-5')}</span>
<div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1"><h2 id="dw-featured-${id}" class="text-[17px] sm:text-lg font-semibold leading-tight text-foreground">${escapeHtml(s.name)}</h2>${tag('bundled', 'Sister project')}</div>
${switchButton(s, on)}
</div>
<p class="mt-3 max-w-3xl text-sm leading-relaxed text-foreground">${escapeHtml(info.about)}</p>
${on ? status(s, info, polling, modeSelect(s)) : ''}
<p data-featured-msg role="status" aria-live="polite" class="empty:hidden"></p>
<div class="mt-3 flex flex-col gap-3 border-t border-primary/20 pt-3 sm:flex-row sm:items-center sm:justify-between">
<p class="max-w-2xl text-xs leading-relaxed text-muted-foreground">${escapeHtml(info.note)}</p>
<div class="flex shrink-0 flex-wrap gap-2"><a href="${escapeHtml(info.homepage)}" target="_blank" rel="noopener noreferrer" class="${btnCls('outline', true)}">See the list</a>${btn('View definition', { variant: 'ghost', compact: true, attrs: `data-source-edit="${id}"` })}</div>
</div>
</section>`;
  }).join('');
}
