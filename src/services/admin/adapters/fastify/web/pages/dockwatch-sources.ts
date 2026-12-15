// Dockwatch → Custom sources panel (ADR 0018): versioned source definitions, audit-first
// mode, snapshot freshness, and an editor that validates/tests/saves from the browser.
// Operator data (names, descriptions, the definition JSON) is always escaped.

import { escapeHtml } from '../components.js';
import type { CustomSourceSummary, SourceModeView } from '../types.js';
import { btn, panel, tag, FIELD } from '../ui.js';
import { DOCKWATCH_SOURCES_SCRIPT } from './dockwatch-sources-script.js';

const TH = 'px-3.5 py-2 text-left font-mono text-[11px] font-normal uppercase tracking-wider text-faint';
const TD = 'px-3.5 py-2.5 align-top';
const SUBHEAD = 'font-mono text-[11px] uppercase tracking-wider text-faint';
const MODES: readonly SourceModeView[] = ['audit', 'review', 'block'];
const MODE_TAG: Record<SourceModeView, string> = { audit: 'neutral', review: 'approval', block: 'deny' };

export interface CustomSourcesView {
  readonly sources?: readonly CustomSourceSummary[];
  readonly unavailable?: boolean;
  readonly template?: unknown;
}

function table(columns: readonly string[], rows: string): string {
  return `<div class="-mx-3.5 -mb-3.5 overflow-x-auto border-t border-border-strong"><table class="w-full min-w-[48rem] border-collapse text-sm"><thead><tr class="border-b border-border-strong">${columns
    .map((c) => `<th scope="col" class="${TH}">${escapeHtml(c)}</th>`)
    .join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function modeOptions(selected: SourceModeView): string {
  return MODES.map((mode) => `<option value="${mode}"${mode === selected ? ' selected' : ''}>${mode}</option>`).join('');
}

function snapshotCell(s: CustomSourceSummary): string {
  if (!s.snapshot) return '<span class="text-faint">—</span>';
  const freshness = s.snapshot.stale ? tag('degraded', 'stale') : tag('healthy', 'fresh');
  return `<div class="flex flex-wrap items-center gap-1">${freshness}<span class="font-mono text-[11px] text-faint">${escapeHtml(
    `${s.snapshot.indicators} indicators`,
  )}</span></div>`;
}

function row(s: CustomSourceSummary): string {
  const id = escapeHtml(s.id);
  const active = s.activeVersion === null ? '<span class="text-faint">—</span>' : escapeHtml(`#${s.activeVersion}`);
  const description = s.description
    ? `<div class="mt-0.5 text-[11px] text-faint">${escapeHtml(s.description)}</div>`
    : '';
  return `<tr data-source-row="${id}" class="border-b border-border-strong/60">
  <td class="${TD}"><span class="break-all font-mono font-semibold">${id}</span></td>
  <td class="${TD}">${escapeHtml(s.name)}${description}</td>
  <td class="${TD} font-mono">${active}</td>
  <td class="${TD} font-mono">${escapeHtml(`#${s.latestVersion}`)}</td>
  <td class="${TD}">${tag(MODE_TAG[s.mode], s.mode)}</td>
  <td class="${TD}">${snapshotCell(s)}</td>
  <td class="${TD}"><div class="flex flex-wrap items-center gap-2">
    ${btn('Edit', { variant: 'outline', attrs: `data-source-edit="${id}"` })}
    ${btn('Activate latest', { variant: 'outline', attrs: `data-source-activate="${id}" data-latest-version="${escapeHtml(String(s.latestVersion))}"` })}
    ${btn('Deactivate', { variant: 'danger', attrs: `data-source-deactivate="${id}"` })}
    <select data-source-mode="${id}" data-mode="${s.mode}" aria-label="Mode for ${id}" class="${FIELD} w-auto font-mono text-xs">${modeOptions(s.mode)}</select>
  </div></td>
</tr>`;
}

function editor(template: unknown): string {
  const starter = template === undefined ? '' : escapeHtml(JSON.stringify(template, null, 2));
  return `<div class="mt-4 space-y-2 border-t border-border-strong pt-4">
    <h3 class="${SUBHEAD}">Edit definition</h3>
    <p class="text-xs text-muted-foreground">Pick Edit on a row to load its newest saved version, or start from the template. Saving creates a new immutable version; it does not activate it.</p>
    <textarea id="dockwatch-source-editor" rows="14" spellcheck="false" autocomplete="off" class="${FIELD} font-mono text-xs" aria-label="Custom source definition JSON">${starter}</textarea>
    <div class="flex flex-wrap items-center gap-2">
      ${btn('Validate', { variant: 'outline', attrs: 'id="dockwatch-source-validate"' })}
      ${btn('Test', { variant: 'outline', attrs: 'id="dockwatch-source-test"' })}
      ${btn('Save as new version', { variant: 'primary', attrs: 'id="dockwatch-source-save"' })}
    </div>
    <p id="dockwatch-source-msg" class="empty:hidden text-sm text-destructive" role="status" aria-live="polite"></p>
    <ul id="dockwatch-source-errors" class="empty:hidden list-disc pl-5 text-xs text-destructive" role="alert"></ul>
    <div id="dockwatch-source-test-output" class="text-xs text-muted-foreground"></div>
  </div>`;
}

const NOTE =
  '<p class="mb-3 text-xs text-muted-foreground">New sources start in <strong>AUDIT</strong> mode: findings are logged and shown, never block. Promoting to <strong>review</strong> or <strong>block</strong> requires confirmation. Secrets are referenced by name (<code class="font-mono">secretRef</code>) and are set via environment variables — never typed here.</p>';

export function renderCustomSourcesSection(view: CustomSourcesView | undefined): string {
  if (!view) return '';
  if (view.unavailable) {
    return panel({
      title: 'Custom sources',
      cls: 'mt-4',
      body: '<p class="font-semibold text-destructive">Custom sources unavailable</p><p class="mt-1 text-sm text-muted-foreground">Could not read the custom sources.</p>',
    });
  }
  const sources = view.sources ?? [];
  const rows = sources.map(row).join('');
  const body =
    sources.length === 0
      ? '<p class="text-sm text-muted-foreground">No custom sources yet.</p>'
      : table(['Source', 'Name', 'Active', 'Latest', 'Mode', 'Snapshot', 'Actions'], rows);
  return panel({
    title: 'Custom sources',
    cls: 'mt-4',
    body: `${NOTE}${body}${editor(view.template)}<script>${DOCKWATCH_SOURCES_SCRIPT}</script>`,
  });
}
