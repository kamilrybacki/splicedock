// Dockwatch → Sources & Wizard tab (ADR 0018):
// Unified threat source registry + 4-step OSINT integration wizard organized by
// connection/ingestion protocol (Static Datasets, API, Feeds) following the
// pipeline: Fetch -> User TS Processor -> OSINT Contract -> Guard Decision.
// Operator data (names, descriptions, definitions) is always escaped via escapeHtml.

import { escapeHtml } from '../components.js';
import type { CustomSourceSummary, SourceModeView } from '../types.js';
import { FIELD, btn, icon, panel, tag } from '../ui.js';
import type { DockwatchPageSource } from './dockwatch.js';
import { renderDockwatchAuthoringBanner } from './dockwatch-authoring-banner.js';
import { DOCKWATCH_SOURCES_SCRIPT } from './dockwatch-sources-script.js';

const TH = 'px-3 py-2.5 text-left text-[13px] font-medium text-faint whitespace-nowrap';
const TD = 'px-3 py-3 align-middle';
const LABEL = 'mb-1.5 block text-[13px] font-medium text-muted-foreground';
const MODES: readonly SourceModeView[] = ['audit', 'review', 'block'];
const MODE_LABEL: Record<SourceModeView, string> = {
  audit: 'Watching (audit)',
  review: 'Ask me (review)',
  block: 'Blocking (block)',
};
const MODE_SELECT_CLS: Record<SourceModeView, string> = {
  audit: 'border-info/50 text-info',
  review: 'border-warning/60 text-warning',
  block: 'border-destructive/60 text-destructive',
};

export interface CustomSourcesView {
  readonly sources?: readonly CustomSourceSummary[];
  readonly unavailable?: boolean;
  readonly template?: unknown;
}

const CATEGORIES: ReadonlyArray<{
  readonly key: 'static-dataset' | 'api' | 'feed';
  readonly name: string;
  readonly badge: string;
  readonly protocol: string;
  readonly blurb: string;
}> = [
  {
    key: 'static-dataset',
    name: 'Static Datasets',
    badge: 'TEXT · CSV · JSON',
    protocol: 'HTTPS FILE SNAPSHOT',
    blurb: 'Periodic download of static domain blocklists, CSV tables, or published JSON registries.',
  },
  {
    key: 'api',
    name: 'API',
    badge: 'REST · JSON',
    protocol: 'HTTPS + AUTH HEADER',
    blurb: 'Authenticated REST endpoint (secretRef / secretHeader) queried on a schedule and normalized via TS processor.',
  },
  {
    key: 'feed',
    name: 'Feeds',
    badge: 'JSONL · SIGNED JSON',
    protocol: 'POLLING OSINT FEED',
    blurb: 'Structured advisory or IOC streams (JSONL / OSV-like feeds) with optional Ed25519 signature verification.',
  },
];

function table(columns: readonly string[], rows: string): string {
  const lastIdx = columns.length - 1;
  return `<div class="-mx-3.5 -mb-3.5 hidden md:block sm:-mx-5 sm:-mb-5 overflow-x-auto border-t border-border"><table class="w-full min-w-[42rem] border-collapse text-sm"><thead><tr class="border-b border-border">${columns
    .map((c, idx) => `<th scope="col" class="${TH}${idx === lastIdx ? ' text-right' : ''}">${escapeHtml(c)}</th>`)
    .join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function mobileSourceCard(s: CustomSourceSummary): string {
  const id = escapeHtml(s.id);
  const freshness = !s.snapshot
    ? '<span class="text-xs text-faint">No snapshot</span>'
    : s.snapshot.stale
      ? tag('degraded', 'stale')
      : tag('healthy', 'fresh');
  const countTxt = s.snapshot ? `${s.snapshot.indicators.toLocaleString('en')} indicators` : 'not fetched';
  const verTxt = s.activeVersion === null ? `inactive #${s.latestVersion}` : s.activeVersion === s.latestVersion ? `#${s.activeVersion}` : `#${s.activeVersion} → #${s.latestVersion}`;
  const needsActivate = s.activeVersion !== s.latestVersion;
  const activateBtn = needsActivate
    ? btn(`Activate #${s.latestVersion}`, {
        variant: 'outline',
        compact: true,
        attrs: `data-source-activate="${id}" data-latest-version="${escapeHtml(String(s.latestVersion))}"`,
      })
    : '';
  const deactivateBtn =
    s.activeVersion !== null
      ? btn('Off', {
          variant: 'danger',
          compact: true,
          attrs: `data-source-deactivate="${id}" aria-label="Deactivate ${id}"`,
        })
      : '';
  return `<div data-source-card="${id}" class="py-3 first:pt-1 last:pb-0">
  <div class="flex items-start justify-between gap-2">
    <div class="min-w-0">
      <div class="truncate text-[14.5px] font-semibold text-foreground">${escapeHtml(s.name)}</div>
      <div class="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-xs text-faint">
        <span>${id}</span><span>·</span><span>${escapeHtml(verTxt)}</span><span>·</span><span>${escapeHtml(countTxt)}</span>
      </div>
    </div>
    <div class="shrink-0">${freshness}</div>
  </div>
  <div class="mt-2.5 flex items-center gap-2">
    <select data-source-mode="${id}" data-mode="${s.mode}" aria-label="Mode for ${id}" class="h-8 min-w-0 flex-1 cursor-pointer rounded-lg border bg-background px-2 text-xs font-semibold focus-visible:outline-2 ${MODE_SELECT_CLS[s.mode]}">${modeOptions(s.mode)}</select>
    ${btn('Edit', { variant: 'outline', compact: true, attrs: `data-source-edit="${id}"` })}
    ${activateBtn}
    ${deactivateBtn}
  </div>
</div>`;
}

function modeOptions(selected: SourceModeView): string {
  return MODES.map((mode) => `<option value="${mode}"${mode === selected ? ' selected' : ''}>${escapeHtml(MODE_LABEL[mode])}</option>`).join('');
}

function snapshotCell(s: CustomSourceSummary): string {
  if (!s.snapshot) return '<span class="text-faint">—</span>';
  const freshness = s.snapshot.stale ? tag('degraded', 'stale') : tag('healthy', 'fresh');
  return `<div class="flex items-center gap-2 whitespace-nowrap">${freshness}<span class="font-mono text-xs text-muted-foreground">${escapeHtml(
    `${s.snapshot.indicators} indicators`,
  )}</span></div>`;
}

function versionCell(s: CustomSourceSummary): string {
  if (s.activeVersion === null) {
    return `<span class="font-mono text-xs whitespace-nowrap"><span class="text-faint">inactive</span> <span class="text-muted-foreground">${escapeHtml(`#${s.latestVersion}`)}</span></span>`;
  }
  if (s.activeVersion === s.latestVersion) {
    return `<span class="font-mono text-xs text-foreground whitespace-nowrap">${escapeHtml(`#${s.activeVersion}`)}</span>`;
  }
  return `<span class="font-mono text-xs whitespace-nowrap">${escapeHtml(`#${s.activeVersion}`)} <span class="text-warning">→ ${escapeHtml(`#${s.latestVersion}`)}</span></span>`;
}

function bundledRow(b: DockwatchPageSource): string {
  const total = Object.values(b.indicatorCounts).reduce((a, n) => a + n, 0);
  const freshness = b.fresh ? tag('healthy', 'fresh') : tag('degraded', 'stale');
  return `<tr data-bundled-row="${escapeHtml(b.source)}" class="border-b border-border-strong/60 bg-background/40">
  <td class="${TD}"><div class="flex items-center gap-1.5 whitespace-nowrap">${icon('lock', 'size-3 text-faint')}<span class="font-mono font-semibold">${escapeHtml(b.source)}</span></div></td>
  <td class="${TD}"><span class="font-mono text-xs text-faint">fail-closed · read-only</span></td>
  <td class="${TD} font-mono text-xs whitespace-nowrap">${b.revision === null ? '<span class="text-faint">—</span>' : escapeHtml(`#${b.revision}`)}</td>
  <td class="${TD}"><div class="flex items-center gap-2 whitespace-nowrap">${freshness}<span class="font-mono text-xs text-muted-foreground">${escapeHtml(`${total} indicators`)}</span></div></td>
  <td class="${TD}">${tag('block', 'fail-closed')}</td>
  <td class="${TD} text-right"><span class="font-mono text-[11px] uppercase text-faint whitespace-nowrap">managed by config</span></td>
</tr>`;
}

function row(s: CustomSourceSummary): string {
  const id = escapeHtml(s.id);
  const description = s.description
    ? `<div class="mt-0.5 text-[11px] text-faint">${escapeHtml(s.description)}</div>`
    : '';
  const needsActivate = s.activeVersion !== s.latestVersion;
  const activateBtn = needsActivate
    ? btn(`Activate #${s.latestVersion}`, {
        variant: 'outline',
        compact: true,
        attrs: `data-source-activate="${id}" data-latest-version="${escapeHtml(String(s.latestVersion))}"`,
      })
    : '';
  const deactivateBtn =
    s.activeVersion !== null
      ? btn('Deactivate', {
          variant: 'danger',
          compact: true,
          attrs: `data-source-deactivate="${id}"`,
        })
      : '';
  return `<tr data-source-row="${id}" class="border-b border-border-strong/60 transition-colors hover:bg-secondary/50">
  <td class="${TD}"><span class="font-mono font-semibold text-foreground whitespace-nowrap">${id}</span></td>
  <td class="${TD}"><div class="text-sm text-foreground">${escapeHtml(s.name)}</div>${description}</td>
  <td class="${TD}">${versionCell(s)}</td>
  <td class="${TD}">${snapshotCell(s)}</td>
  <td class="${TD}"><select data-source-mode="${id}" data-mode="${s.mode}" aria-label="Mode for ${id}" class="h-8 w-[9.5rem] cursor-pointer rounded-lg border bg-background px-2 text-[13px] font-semibold focus-visible:outline-2 ${MODE_SELECT_CLS[s.mode]}">${modeOptions(s.mode)}</select></td>
  <td class="${TD} text-right"><div class="inline-flex flex-nowrap items-center justify-end gap-1.5">
    ${btn('Edit / YAML', { variant: 'outline', compact: true, attrs: `data-source-edit="${id}"` })}
    ${activateBtn}
    ${deactivateBtn}
  </div></td>
</tr>`;
}

function wizardPanel(template: unknown): string {
  const starter = template === undefined ? '' : escapeHtml(JSON.stringify(template, null, 2));
  const categoryCards = CATEGORIES.map(
    (c, idx) => `<button type="button" data-dw-preset="${c.key}" class="flex flex-col justify-between rounded-xl border ${idx === 0 ? 'border-primary bg-accent/40' : 'border-border bg-background hover:bg-secondary'} p-4 text-left transition-colors">
  <div>
    <div class="flex items-center justify-between gap-2">
      <span class="text-[15px] font-semibold text-foreground">${escapeHtml(c.name)}</span>
      <span class="rounded-full border border-border px-2 py-0.5 font-mono text-[11px] text-primary">${c.badge}</span>
    </div>
    <p class="mt-1.5 text-[13.5px] leading-snug text-muted-foreground">${escapeHtml(c.blurb)}</p>
  </div>
  <div class="mt-3 text-xs text-faint">${escapeHtml(c.protocol)}</div>
</button>`,
  ).join('');

  const stepButtons = [
    ['0', '1. Choose & Connect'],
    ['1', '2. Parse & Preview'],
    ['2', '3. Transform (OSINT)'],
    ['3', '4. Start Safely'],
  ]
    .map(
      ([idx, title]) => `<button type="button" data-dw-wiz-step="${idx}" class="flex w-full items-center justify-between rounded-lg border ${idx === '0' ? 'border-primary bg-primary font-semibold text-primary-foreground' : 'border-border bg-background text-muted-foreground hover:bg-secondary'} px-3 py-2 text-left text-[13.5px] transition-colors">
  <span class="truncate">${title}</span>
</button>`,
    )
    .join('');

  const pipelineStrip = `<div class="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background px-3.5 py-2.5 text-[13px]">
  <span class="font-medium text-faint">OSINT Pipeline:</span>
  <span class="rounded-md bg-secondary px-2 py-0.5 text-foreground">Source</span>
  <span class="text-faint">→</span>
  <span class="rounded-md bg-accent px-2 py-0.5 font-medium text-accent-foreground">TS Processor</span>
  <span class="text-faint">→</span>
  <span class="rounded-md bg-secondary px-2 py-0.5 font-mono text-xs text-foreground">{ kind, value, label }</span>
  <span class="text-faint">→</span>
  <span class="rounded-md bg-warning/15 px-2 py-0.5 font-medium text-warning">Decision</span>
</div>`;

  const body = `<div id="dw-source-wizard" class="space-y-4">
<div id="dw-wiz-editing-banner" class="hidden flex-wrap items-center justify-between gap-2 border border-primary bg-accent/40 px-3 py-2 font-mono text-xs">
  <span id="dw-wiz-editing-label" class="font-bold text-primary"></span>
  <div class="flex flex-wrap items-center gap-2">
    <button type="button" id="dw-wiz-open-step1" class="border border-border-strong bg-background px-2 py-0.5 text-[11px] uppercase text-foreground hover:bg-secondary">Edit Fields (Steps 1–3)</button>
    <button type="button" id="dw-wiz-reset-new" class="border border-border-strong bg-background px-2 py-0.5 text-[11px] uppercase text-muted-foreground hover:bg-secondary">+ New Source</button>
  </div>
</div>
${pipelineStrip}
<div class="grid grid-cols-2 gap-1.5 sm:grid-cols-4" role="tablist" aria-label="Custom source wizard steps">${stepButtons}</div>

<!-- STEP 1: Protocol & Fetch -->
<div data-dw-wiz-pane="0" class="space-y-4">
  <div>
    <div class="${LABEL}">Select integration protocol / category</div>
    <div class="grid gap-2.5 sm:grid-cols-3">${categoryCards}</div>
  </div>
  <div class="grid gap-3 sm:grid-cols-2">
    <div>
      <label class="${LABEL}" for="dw-wiz-id">Source ID (stored as custom:&lt;id&gt;)</label>
      <input id="dw-wiz-id" type="text" autocomplete="off" spellcheck="false" placeholder="my-osint-source" class="${FIELD} font-mono text-xs">
    </div>
    <div>
      <label class="${LABEL}" for="dw-wiz-title">Display Title</label>
      <input id="dw-wiz-title" type="text" placeholder="Human-readable source title" class="${FIELD} text-xs">
    </div>
  </div>
  <div>
    <div class="mb-1 flex flex-wrap items-center justify-between gap-2">
      <label class="font-mono text-[11px] uppercase text-muted-foreground" for="dw-wiz-url">Endpoint URL (HTTPS only · SSRF guarded)</label>
      <div class="flex flex-wrap gap-1.5 font-mono text-[10px]">
        <button type="button" data-dw-ssrf-demo="http://169.254.169.254/latest/meta-data/" class="border border-border px-1.5 py-0.5 text-faint hover:border-destructive hover:text-destructive">Test SSRF: 169.254.169.254</button>
        <button type="button" data-dw-ssrf-demo="https://127.0.0.1/feed.json" class="border border-border px-1.5 py-0.5 text-faint hover:border-destructive hover:text-destructive">Test SSRF: 127.0.0.1</button>
      </div>
    </div>
    <input id="dw-wiz-url" type="url" autocomplete="off" spellcheck="false" placeholder="https://example.org/dataset.txt" class="${FIELD} font-mono text-xs">
    <p id="dw-wiz-ssrf-status" class="mt-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-muted-foreground" role="status">Enter an https:// URL to run real-time SSRF validation.</p>
  </div>
  <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
    <div>
      <label class="${LABEL}" for="dw-wiz-secret-ref">secretRef (optional, env SPLICEDOCK_SOURCE_SECRET_*)</label>
      <input id="dw-wiz-secret-ref" type="text" autocomplete="off" spellcheck="false" placeholder="api-token" class="${FIELD} font-mono text-xs">
    </div>
    <div>
      <label class="${LABEL}" for="dw-wiz-secret-header">secretHeader</label>
      <input id="dw-wiz-secret-header" type="text" autocomplete="off" spellcheck="false" value="Authorization" class="${FIELD} font-mono text-xs">
    </div>
    <div>
      <label class="${LABEL}" for="dw-wiz-interval">Poll interval (min)</label>
      <input id="dw-wiz-interval" type="number" min="1" value="60" class="${FIELD} font-mono text-xs">
    </div>
    <div>
      <label class="${LABEL}" for="dw-wiz-maxage">Max age (hours)</label>
      <input id="dw-wiz-maxage" type="number" min="1" value="24" class="${FIELD} font-mono text-xs">
    </div>
  </div>
</div>

<!-- STEP 2: Parse & Sample -->
<div data-dw-wiz-pane="1" class="hidden space-y-4">
  <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
    <div>
      <label class="${LABEL}" for="dw-wiz-parser">Payload Format</label>
      <select id="dw-wiz-parser" class="${FIELD} font-mono text-xs">
        <option value="text">Text (1 record / line)</option>
        <option value="csv">CSV (header + rows)</option>
        <option value="json">JSON (JSONPath array)</option>
        <option value="jsonl">JSONL (newline JSON)</option>
      </select>
    </div>
    <div id="dw-wiz-path-wrap">
      <label class="${LABEL}" for="dw-wiz-path">JSON Array Path</label>
      <input id="dw-wiz-path" type="text" value="$.items" placeholder="$.items" class="${FIELD} font-mono text-xs">
    </div>
    <div>
      <label class="${LABEL}" for="dw-wiz-kind">Default Indicator Kind</label>
      <select id="dw-wiz-kind" class="${FIELD} font-mono text-xs">
        <option value="host">host</option>
        <option value="package">package</option>
      </select>
    </div>
    <div>
      <label class="${LABEL}" for="dw-wiz-value">Value Field Path</label>
      <input id="dw-wiz-value" type="text" value="$" placeholder="$.domain or $" class="${FIELD} font-mono text-xs">
    </div>
    <div>
      <label class="${LABEL}" for="dw-wiz-transform">Transform</label>
      <select id="dw-wiz-transform" class="${FIELD} font-mono text-xs">
        <option value="lowercase">lowercase</option>
        <option value="url-host">url-host</option>
        <option value="none">none</option>
      </select>
    </div>
  </div>
  <div class="grid gap-4 lg:grid-cols-2">
    <div>
      <label class="${LABEL}" for="dw-wiz-sample">Sample Raw Response (paste payload to test parser)</label>
      <textarea id="dw-wiz-sample" rows="10" spellcheck="false" class="${FIELD} font-mono text-xs"></textarea>
    </div>
    <div class="min-w-0">
      <div class="mb-1 flex items-center justify-between font-mono text-[11px] uppercase text-muted-foreground">
        <span>Parsed Raw Records</span>
        <span id="dw-wiz-preview-count" class="text-primary">0 rows</span>
      </div>
      <div class="max-h-[248px] overflow-auto rounded-lg border border-border bg-background">
        <table class="w-full text-xs">
          <thead class="sticky top-0 bg-secondary text-left font-mono uppercase text-faint">
            <tr class="border-b border-border-strong">
              <th class="px-2 py-1.5 font-normal">#</th>
              <th class="px-2 py-1.5 font-normal">Mapped Candidate</th>
              <th class="px-2 py-1.5 font-normal">Raw Row</th>
            </tr>
          </thead>
          <tbody id="dw-wiz-preview-body" class="font-mono"></tbody>
        </table>
      </div>
    </div>
  </div>
</div>

<!-- STEP 3: User TS Processor -> OSINT Contract -->
<div data-dw-wiz-pane="2" class="hidden space-y-4">
  <div class="space-y-3 rounded-xl border border-border bg-background p-3 text-xs">
    <div class="flex items-start gap-2 font-mono text-muted-foreground">
      ${icon('code2', 'mt-0.5 size-3.5 shrink-0 text-primary')}
      <span class="min-w-0 leading-relaxed">QuickJS sandbox · OSINT output contract: <code class="break-words text-primary">{ kind: "host"|"package", value, label }</code></span>
    </div>
    <div class="grid gap-2.5 sm:grid-cols-2">
      <div class="min-w-0">
        <label class="${LABEL}" for="dw-wiz-proc-mode">Processor mode</label>
        <select id="dw-wiz-proc-mode" class="${FIELD} font-mono text-xs">
          <option value="process">process(row) → OSINT indicators[]</option>
          <option value="classify">classify(record) → label</option>
          <option value="none">Direct mapping (defaultLabel)</option>
        </select>
      </div>
      <div class="min-w-0">
        <label class="${LABEL}" for="dw-wiz-default-label">Default label</label>
        <select id="dw-wiz-default-label" class="${FIELD} font-mono text-xs">
          <option value="informational">informational</option>
          <option value="suspicious" selected>suspicious</option>
          <option value="malicious">malicious</option>
        </select>
      </div>
    </div>
  </div>
  <div class="grid gap-4 lg:grid-cols-2">
    <div class="min-w-0">
      <div class="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <label class="text-[13px] font-medium text-muted-foreground" for="dw-wiz-classify">User TypeScript function</label>
        ${btn(`${icon('play')} Test against sample`, { variant: 'primary', compact: true, attrs: 'id="dw-wiz-run-sample"' })}
      </div>
      <textarea id="dw-wiz-classify" rows="10" spellcheck="false" class="${FIELD} font-mono text-xs"></textarea>
    </div>
    <div class="min-w-0">
      <div class="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[13px] font-medium text-muted-foreground">
        <span>Structured OSINT contract output</span>
        <span id="dw-wiz-classify-summary" class="font-mono text-xs text-primary"></span>
      </div>
      <div id="dw-wiz-classify-out" class="max-h-[248px] overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-xs text-muted-foreground">
        Click "Test against sample" to run your TS function and inspect the normalized OSINT indicators before saving.
      </div>
    </div>
  </div>
</div>

<!-- STEP 4: Decision & Safe Deploy -->
<div data-dw-wiz-pane="3" class="hidden space-y-4">
  <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/50 bg-accent/35 p-3">
    <div class="min-w-0">
      <div class="font-mono text-xs font-bold uppercase text-primary">Safe Start Enforced · AUDIT Mode (ADR 0018)</div>
      <p class="mt-0.5 text-xs text-muted-foreground">Structured OSINT labels flow into the per-source decision gate: <strong>AUDIT</strong> logs only, <strong>REVIEW</strong> queues human approval, <strong>BLOCK</strong> denies malicious matches. New sources always start in <strong>AUDIT</strong>.</p>
    </div>
    ${tag('audit', 'initial mode: audit')}
  </div>
  <div class="grid gap-4 lg:grid-cols-2">
    <div class="min-w-0">
      <div class="mb-1 flex flex-wrap items-center justify-between gap-2">
        <span class="text-[13px] font-medium text-muted-foreground">Generated Manifest YAML (dockwatch.splicedock/v1)</span>
        ${btn(`${icon('copy')} Copy YAML`, { variant: 'ghost', compact: true, attrs: 'id="dw-wiz-copy-yaml"' })}
      </div>
      <pre id="dw-wiz-yaml" class="max-h-[300px] overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-xs leading-relaxed text-foreground"></pre>
    </div>
    <div class="min-w-0">
      <label class="${LABEL}" for="dockwatch-source-editor">Definition JSON (sent to /admin/dockwatch/sources)</label>
      <textarea id="dockwatch-source-editor" rows="14" spellcheck="false" autocomplete="off" class="${FIELD} font-mono text-xs" aria-label="Custom source definition JSON">${starter}</textarea>
    </div>
  </div>
  <div class="flex flex-wrap items-center gap-2">
    ${btn('Validate', { variant: 'outline', attrs: 'id="dockwatch-source-validate"' })}
    ${btn(`${icon('play')} Test live`, { variant: 'outline', attrs: 'id="dockwatch-source-test"' })}
    ${btn(`${icon('shieldCheck')} Save as new version (AUDIT)`, { variant: 'primary', attrs: 'id="dockwatch-source-save"' })}
  </div>
</div>

<div class="flex items-center justify-between border-t border-border-strong pt-3">
  ${btn(`${icon('chevronLeft')} Back`, { variant: 'outline', attrs: 'id="dw-wiz-prev" disabled' })}
  <span id="dw-wiz-step-indicator" class="font-mono text-[11px] uppercase text-faint">Step 1 of 4</span>
  ${btn(`Next ${icon('chevronRight')}`, { variant: 'primary', attrs: 'id="dw-wiz-next"' })}
</div>

<p id="dockwatch-source-msg" class="empty:hidden text-sm text-destructive" role="status" aria-live="polite"></p>
<ul id="dockwatch-source-errors" class="empty:hidden list-disc pl-5 text-xs text-destructive" role="alert"></ul>
<div id="dockwatch-source-test-output" class="text-xs text-muted-foreground"></div>
</div>`;

  return panel({
    title: 'Custom Threat Source Wizard · ADR 0018',
    cls: 'mt-4 border-primary/70',
    body,
  });
}

const NOTE =
  '<p class="mb-3 text-xs text-muted-foreground">New sources start in <strong>AUDIT</strong> mode: findings are logged and shown, never block. Promoting to <strong>review</strong> or <strong>block</strong> requires confirmation. Secrets are referenced by name (<code class="font-mono">secretRef</code>) and resolved from <code class="font-mono">SPLICEDOCK_SOURCE_SECRET_*</code> environment variables — never typed here.</p>';

export function renderCustomSourcesSection(
  view: CustomSourcesView | undefined,
  bundledSources: readonly DockwatchPageSource[] = [],
): string {
  if (!view) return '';
  if (view.unavailable) {
    return panel({
      title: 'Custom sources',
      cls: 'mt-4',
      body: '<p class="font-semibold text-destructive">Custom sources unavailable</p><p class="mt-1 text-sm text-muted-foreground">Could not read the custom sources.</p>',
    });
  }
  const sources = view.sources ?? [];
  const bundledRows = bundledSources.map(bundledRow).join('');
  const customRows = sources.map(row).join('');
  const allRows = `${bundledRows}${customRows}`;
  const cols = ['Source', 'Name', 'Version', 'Snapshot', 'Mode', 'Actions'];
  const mobileCards = sources.length > 0
    ? `<div class="divide-y divide-border md:hidden">${sources.map(mobileSourceCard).join('')}</div>`
    : '';
  const tableHtml =
    sources.length === 0
      ? `${bundledRows ? table(cols, bundledRows) : ''}<p class="mt-3 text-sm text-muted-foreground">No custom sources yet.</p>`
      : `${mobileCards}${table(cols, allRows)}`;

  const registryPanel = panel({
    title: 'Custom sources',
    action: btn(`${icon('plus')} Add Threat Source`, { variant: 'primary', attrs: 'id="dw-wizard-jump"' }),
    body: `${renderDockwatchAuthoringBanner('sources')}${NOTE}<p id="dw-sources-table-msg" class="mb-2.5 empty:hidden font-mono text-xs text-muted-foreground" role="status" aria-live="polite"></p>${tableHtml}`,
  });

  return `${registryPanel}${wizardPanel(view.template)}<script>${DOCKWATCH_SOURCES_SCRIPT}</script>`;
}
