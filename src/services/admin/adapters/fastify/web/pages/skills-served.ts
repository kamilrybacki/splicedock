// Served-skills panel: a searchable, profile-filterable list of expandable rows.
//
// Expansion uses native <details>, so it needs no script. The filter script only
// toggles the `hidden` attribute on rows; the Copy URI handler only writes
// textContent. Neither ever parses server text as HTML.

import { btn, FIELD, icon, panel, tag } from '../ui.js';
import { escapeHtml } from '../components.js';
import { formatBytes, formatTimestamp } from './skills-format.js';
import { contentsShell, withdrawButton, type SkillsContentsFeatures } from './skills-contents.js';
import type { SkillLinkView, SkillsCatalogServed, SkillUsageView } from '../types.js';

const SHORT_DIGEST_LENGTH = 19; // "sha256:" + 12 hex chars

export const SERVED_SCRIPT = `(function () {
  var search = document.getElementById('skills-search');
  var select = document.getElementById('skills-profile-filter');
  var empty = document.getElementById('skills-no-match');
  var rows = document.querySelectorAll('[data-skill-name]');
  function apply() {
    var needle = search ? search.value.trim().toLowerCase() : '';
    var profile = select && select.selectedIndex > 0 ? select.value : null;
    var visible = 0;
    Array.prototype.forEach.call(rows, function (row) {
      var text = row.getAttribute('data-skill-text') || '';
      var profiles = [];
      try { profiles = JSON.parse(row.getAttribute('data-skill-profiles') || '[]'); } catch (e) { profiles = []; }
      var match = (!needle || text.indexOf(needle) !== -1) && (profile === null || profiles.indexOf(profile) !== -1);
      if (match) { row.removeAttribute('hidden'); visible += 1; } else { row.setAttribute('hidden', ''); }
    });
    if (empty) { if (visible === 0 && rows.length > 0) empty.removeAttribute('hidden'); else empty.setAttribute('hidden', ''); }
  }
  if (search) search.addEventListener('input', apply);
  if (select) select.addEventListener('change', apply);
  document.addEventListener('click', function (event) {
    var target = event.target;
    var button = target && target.closest ? target.closest('[data-copy-uri]') : null;
    if (!button) return;
    var label = button.querySelector('[data-copy-label]');
    function done(text) { if (label) label.textContent = text; }
    if (!navigator.clipboard || !navigator.clipboard.writeText) { done('Copy unavailable'); return; }
    navigator.clipboard.writeText(button.getAttribute('data-copy-uri') || '').then(
      function () { done('Copied'); },
      function () { done('Copy failed'); }
    );
  });
})();`;

function profileTags(profiles: ReadonlyArray<string>): string {
  if (profiles.length === 0) return '<span class="text-xs text-warning">No profile can use this skill</span>';
  return profiles.map(name => tag('', name)).join(' ');
}

/** Shared usage map keyed by skill path; undefined hides the figures entirely. */
export type SkillUsageMap = ReadonlyMap<string, SkillUsageView>;

/** Discovery-hint links keyed by skill path; undefined hides the section (hints off). */
export type SkillLinksMap = ReadonlyMap<string, readonly SkillLinkView[]>;

function linksSection(skill: SkillsCatalogServed, links: SkillLinksMap | undefined): string {
  if (links === undefined) return '';
  const list = links.get(skill.path) ?? [];
  const body = list.length === 0
    ? '<span class="text-xs text-muted-foreground">none</span>'
    : list.map(link => `<span class="inline-flex items-center gap-1 border border-border px-1.5 py-0.5 font-mono text-[11px] text-foreground" data-link-source="${escapeHtml(link.source)}">${escapeHtml(link.tool)}<span class="text-faint">${link.source === 'override' ? 'override' : 'reference'}</span></span>`).join('');
  return `<div><div class="font-mono text-[11px] uppercase tracking-wider text-faint">Linked tools (discovery hints)</div><div class="mt-1 flex flex-wrap items-center gap-1" data-skill-links>${body}</div></div>`;
}

function usageSpans(skill: SkillsCatalogServed, usage: SkillUsageMap | undefined): string {
  if (usage === undefined) return '';
  const stat = usage.get(skill.path);
  const reads = stat?.reads24h ?? 0;
  const label = `${reads.toLocaleString('en')} ${reads === 1 ? 'read' : 'reads'} · 24h`;
  const last = `last read ${stat === undefined ? 'never' : formatTimestamp(stat.lastRead)}`;
  return `<span>${escapeHtml(label)}</span><span>${escapeHtml(last)}</span>`;
}

function metaLine(skill: SkillsCatalogServed, usage: SkillUsageMap | undefined): string {
  const files = `${skill.fileCount} ${skill.fileCount === 1 ? 'file' : 'files'} · ${formatBytes(skill.totalBytes)}`;
  const profiles = skill.profiles.length === 0 ? 'no profile' : `profiles: ${skill.profiles.join(', ')}`;
  return `<div class="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[11px] text-faint"><span class="break-all">${escapeHtml(skill.uri)}</span><span>${escapeHtml(files)}</span><span class="break-all">${escapeHtml(profiles)}</span>${usageSpans(skill, usage)}</div>`;
}

function expandedPanel(skill: SkillsCatalogServed, features: SkillsContentsFeatures, links: SkillLinksMap | undefined): string {
  const copy = btn(`${icon('copy')}<span data-copy-label>Copy URI</span>`, {
    variant: 'outline',
    attrs: `data-copy-uri="${escapeHtml(skill.uri)}"`,
  });
  return `<div class="mb-3 space-y-3 border border-border bg-secondary/40 p-3">
<p class="break-words text-sm text-foreground">${escapeHtml(skill.description)}</p>
<div><div class="font-mono text-[11px] uppercase tracking-wider text-faint">Available to profiles</div><div class="mt-1 flex flex-wrap items-center gap-1">${profileTags(skill.profiles)}</div></div>
${linksSection(skill, links)}
<div><div class="font-mono text-[11px] uppercase tracking-wider text-faint">Location</div><div class="mt-1 break-all font-mono text-xs text-muted-foreground">${escapeHtml(skill.path)}</div></div>
${features.contents ? contentsShell(skill) : ''}
<div class="flex flex-wrap justify-end gap-2 sm:justify-start">${copy}${features.withdraw.has(skill.path) ? withdrawButton(skill) : ''}</div>
</div>`;
}

function servedRow(skill: SkillsCatalogServed, features: SkillsContentsFeatures, usage: SkillUsageMap | undefined, links: SkillLinksMap | undefined): string {
  const searchText = `${skill.name} ${skill.description}`.toLowerCase();
  return `<li data-skill-name="${escapeHtml(skill.name)}" data-skill-text="${escapeHtml(searchText)}" data-skill-profiles="${escapeHtml(JSON.stringify(skill.profiles))}">
<details class="group">
<summary class="-mx-2.5 flex cursor-pointer list-none items-start gap-2 rounded-[3px] px-2.5 py-3 transition-colors hover:bg-secondary/50 [&::-webkit-details-marker]:hidden">
<span class="mt-0.5 shrink-0 text-faint">${icon('chevronDown', 'size-4 transition-transform group-open:rotate-180')}</span>
<span class="min-w-0 flex-1">
<span class="flex flex-wrap items-baseline gap-x-2 gap-y-1"><span class="break-all font-mono text-sm font-bold text-foreground">${escapeHtml(skill.name)}</span><span class="font-mono text-[11px] text-faint" title="Aggregate content digest">${escapeHtml(skill.digest.slice(0, SHORT_DIGEST_LENGTH))}</span>${tag('allow', 'served')}</span>
<span class="mt-1 line-clamp-2 block break-words text-sm text-muted-foreground">${escapeHtml(skill.description)}</span>
${metaLine(skill, usage)}
</span>
</summary>
${expandedPanel(skill, features, links)}
</details>
</li>`;
}

function profileOptions(skills: ReadonlyArray<SkillsCatalogServed>): string {
  const names = [...new Set(skills.flatMap(skill => skill.profiles))].sort();
  return names.map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
}

function filterBar(skills: ReadonlyArray<SkillsCatalogServed>): string {
  return `<div class="mb-2 grid gap-2 sm:grid-cols-[minmax(0,1fr)_180px]">
<label class="relative block"><span class="sr-only">Search skills</span><span class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint">${icon('search')}</span><input id="skills-search" type="search" placeholder="Search name or description" autocomplete="off" class="${FIELD} pl-8"></label>
<label class="block"><span class="sr-only">Filter by profile</span><select id="skills-profile-filter" class="${FIELD}"><option value="all">All profiles</option>${profileOptions(skills)}</select></label>
</div>`;
}

const NO_FEATURES: SkillsContentsFeatures = { contents: false, withdraw: new Set() };

export function servedPanel(
  served: ReadonlyArray<SkillsCatalogServed>,
  features: SkillsContentsFeatures = NO_FEATURES,
  usage?: SkillUsageMap,
  links?: SkillLinksMap,
): string {
  const body = served.length === 0
    ? '<p class="text-sm text-muted-foreground">No skills are being served by this pod.</p>'
    : `${filterBar(served)}<ul class="divide-y divide-border-strong">${served.map(skill => servedRow(skill, features, usage, links)).join('')}</ul>
<p id="skills-no-match" hidden class="py-3 text-sm text-muted-foreground">No skills match.</p>`;
  return panel({ title: `Served skills · ${escapeHtml(String(served.length))}`, body });
}
