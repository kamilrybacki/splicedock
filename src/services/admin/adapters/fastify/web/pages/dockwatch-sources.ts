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

const TH = 'px-3.5 py-2 text-left font-mono text-[11px] font-normal uppercase tracking-wider text-faint whitespace-nowrap';
const TD = 'px-3.5 py-2.5 align-middle';
const LABEL = 'mb-1 block font-mono text-[11px] uppercase text-muted-foreground';
const MODES: readonly SourceModeView[] = ['audit', 'review', 'block'];
const MODE_SELECT_CLS: Record<SourceModeView, string> = {
  audit: 'border-border-strong text-muted-foreground',
  review: 'border-warning/70 text-warning',
  block: 'border-destructive/70 text-destructive',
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
  return `<div class="-mx-3.5 -mb-3.5 overflow-x-auto border-t border-border-strong"><table class="w-full min-w-[48rem] border-collapse text-sm"><thead><tr class="border-b border-border-strong">${columns
    .map((c, idx) => `<th scope="col" class="${TH}${idx === lastIdx ? ' text-right' : ''}">${escapeHtml(c)}</th>`)
    .join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function modeOptions(selected: SourceModeView): string {
  return MODES.map((mode) => `<option value="${mode}"${mode === selected ? ' selected' : ''}>${mode.toUpperCase()}</option>`).join('');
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
  <td class="${TD}"><div class="flex items-center gap-1.5 whitespace-nowrap">${icon('lock', 'size-3 text-faint')}<span class="font-mono font-semibold">${escapeHtml(b.source)}</span>${tag('bundled', 'BUNDLED')}</div></td>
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
  <td class="${TD}"><div class="flex items-center gap-1.5 whitespace-nowrap"><span class="font-mono font-semibold text-foreground">${id}</span>${tag('custom', 'CUSTOM')}</div></td>
  <td class="${TD}"><div class="text-sm text-foreground">${escapeHtml(s.name)}</div>${description}</td>
  <td class="${TD}">${versionCell(s)}</td>
  <td class="${TD}">${snapshotCell(s)}</td>
  <td class="${TD}"><select data-source-mode="${id}" data-mode="${s.mode}" aria-label="Mode for ${id}" class="h-7 w-[6.5rem] cursor-pointer border bg-background px-2 font-mono text-[11px] uppercase focus-visible:outline-2 ${MODE_SELECT_CLS[s.mode]}">${modeOptions(s.mode)}</select></td>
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
    (c, idx) => `<button type="button" data-dw-preset="${c.key}" class="flex flex-col justify-between border ${idx === 0 ? 'border-primary bg-accent/40' : 'border-border bg-background hover:bg-secondary'} p-3 text-left transition-colors">
  <div>
    <div class="flex items-center justify-between gap-2">
      <span class="font-mono text-xs font-bold uppercase text-foreground">${escapeHtml(c.name)}</span>
      <span class="border border-border-strong px-1.5 py-px font-mono text-[10px] text-primary">${c.badge}</span>
    </div>
    <p class="mt-1.5 text-xs leading-snug text-muted-foreground">${escapeHtml(c.blurb)}</p>
  </div>
  <div class="mt-2.5 font-mono text-[10px] uppercase tracking-wider text-faint">${escapeHtml(c.protocol)}</div>
</button>`,
  ).join('');

  const stepButtons = [
    ['0', '1. Protocol & Fetch'],
    ['1', '2. Parse & Sample'],
    ['2', '3. TS Processor (OSINT)'],
    ['3', '4. Decision & Deploy'],
  ]
    .map(
      ([idx, title]) => `<button type="button" data-dw-wiz-step="${idx}" class="flex w-full items-center justify-between border ${idx === '0' ? 'border-primary bg-primary font-bold text-primary-foreground' : 'border-border bg-background text-muted-foreground hover:bg-secondary'} px-2.5 py-2 text-left font-mono text-[11px] uppercase transition-colors">
  <span class="truncate">${title}</span>
</button>`,
    )
    .join('');

  const pipelineStrip = `<div class="flex flex-wrap items-center gap-1.5 border border-border bg-background px-3 py-2 font-mono text-[11px]">
  <span class="uppercase text-faint">OSINT Pipeline:</span>
  <span class="border border-border-strong px-1.5 py-px text-foreground">Source (Dataset / API / Feed)</span>
  <span class="text-faint">→</span>
  <span class="border border-border-strong px-1.5 py-px text-primary">TS Processor</span>
  <span class="text-faint">→</span>
  <span class="border border-border-strong px-1.5 py-px text-foreground">{ kind, value, label }</span>
  <span class="text-faint">→</span>
  <span class="border border-warning/60 px-1.5 py-px text-warning">Guard Decision</span>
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
    <p id="dw-wiz-ssrf-status" class="mt-1.5 border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-muted-foreground" role="status">Enter an https:// URL to run real-time SSRF validation.</p>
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
    <div>
      <div class="mb-1 flex items-center justify-between font-mono text-[11px] uppercase text-muted-foreground">
        <span>Parsed Raw Records</span>
        <span id="dw-wiz-preview-count" class="text-primary">0 rows</span>
      </div>
      <div class="max-h-[248px] overflow-auto border border-border bg-background">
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
  <div class="flex flex-wrap items-center justify-between gap-2 border border-border bg-background px-3 py-2 text-xs">
    <span class="inline-flex items-center gap-1.5 font-mono text-muted-foreground">${icon('code2', 'size-3.5 text-primary')} QuickJS sandbox · OSINT output contract: <code class="text-primary">{ kind: "host"|"package", value, label }</code></span>
    <div class="flex flex-wrap items-center gap-3">
      <label class="inline-flex items-center gap-1.5 font-mono text-xs text-muted-foreground">Processor mode:
        <select id="dw-wiz-proc-mode" class="border border-input bg-card px-2 py-0.5 font-mono text-xs text-foreground">
          <option value="process">process(row) → OSINT indicators[]</option>
          <option value="classify">classify(record) → label</option>
          <option value="none">Direct mapping (defaultLabel)</option>
        </select>
      </label>
      <label class="inline-flex items-center gap-1.5 font-mono text-xs text-muted-foreground">defaultLabel:
        <select id="dw-wiz-default-label" class="border border-input bg-card px-2 py-0.5 font-mono text-xs text-foreground">
          <option value="informational">informational</option>
          <option value="suspicious" selected>suspicious</option>
          <option value="malicious">malicious</option>
        </select>
      </label>
    </div>
  </div>
  <div class="grid gap-4 lg:grid-cols-2">
    <div>
      <div class="mb-1 flex items-center justify-between">
        <label class="font-mono text-[11px] uppercase text-muted-foreground" for="dw-wiz-classify">User TypeScript Function</label>
        ${btn(`${icon('play')} Test against sample`, { variant: 'primary', attrs: 'id="dw-wiz-run-sample"' })}
      </div>
      <textarea id="dw-wiz-classify" rows="10" spellcheck="false" class="${FIELD} font-mono text-xs"></textarea>
    </div>
    <div>
      <div class="mb-1 flex items-center justify-between font-mono text-[11px] uppercase text-muted-foreground">
        <span>Structured OSINT Contract Output</span>
        <span id="dw-wiz-classify-summary" class="text-primary"></span>
      </div>
      <div id="dw-wiz-classify-out" class="max-h-[248px] overflow-auto border border-border bg-background p-2.5 font-mono text-xs text-muted-foreground">
        Click "Test against sample" to run your TS function and inspect the normalized OSINT indicators before saving.
      </div>
    </div>
  </div>
</div>

<!-- STEP 4: Decision & Safe Deploy -->
<div data-dw-wiz-pane="3" class="hidden space-y-4">
  <div class="flex flex-wrap items-center justify-between gap-2 border border-primary/60 bg-accent/35 p-3">
    <div>
      <div class="font-mono text-xs font-bold uppercase text-primary">Safe Start Enforced · AUDIT Mode (ADR 0018)</div>
      <p class="mt-0.5 text-xs text-muted-foreground">Structured OSINT labels flow into the per-source decision gate: <strong>AUDIT</strong> logs only, <strong>REVIEW</strong> queues human approval, <strong>BLOCK</strong> denies malicious matches. New sources always start in <strong>AUDIT</strong>.</p>
    </div>
    ${tag('audit', 'initial mode: audit')}
  </div>
  <div class="grid gap-4 lg:grid-cols-2">
    <div>
      <div class="mb-1 flex items-center justify-between">
        <span class="font-mono text-[11px] uppercase text-muted-foreground">Generated Manifest YAML (dockwatch.splicedock/v1)</span>
        ${btn(`${icon('copy')} Copy YAML`, { variant: 'ghost', attrs: 'id="dw-wiz-copy-yaml"' })}
      </div>
      <pre id="dw-wiz-yaml" class="max-h-[300px] overflow-auto border border-border bg-background p-3 font-mono text-xs leading-relaxed text-foreground"></pre>
    </div>
    <div>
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
  const tableHtml =
    sources.length === 0
      ? `${bundledRows ? table(cols, bundledRows) : ''}<p class="mt-3 text-sm text-muted-foreground">No custom sources yet.</p>`
      : table(cols, allRows);

  const registryPanel = panel({
    title: 'Custom sources',
    action: btn(`${icon('plus')} Add Threat Source`, { variant: 'primary', attrs: 'id="dw-wizard-jump"' }),
    body: `${renderDockwatchAuthoringBanner('sources')}${NOTE}<p id="dw-sources-table-msg" class="mb-2.5 empty:hidden font-mono text-xs text-muted-foreground" role="status" aria-live="polite"></p>${tableHtml}`,
  });

  return `${registryPanel}${wizardPanel(view.template)}<script>${DOCKWATCH_SOURCES_SCRIPT}</script>`;
}
