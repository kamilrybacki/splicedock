// Config page (/admin/config): port of the redesign's routes/config.tsx.
//
// Static markup only. Profile names, manifests, validation errors and
// timestamps are rendered by profile-editor/main.ts using DOM APIs
// (textContent), never interpolated into this HTML.
//
// Hidden vs the design (no backend exists for them):
//  - the "Gateway settings" panel (listen address, approval TTL, audit
//    retention, strong-consent tools, SSE and automatic-approvals toggles);
//  - the "Policy editor" tab: the real editor is the YAML manifest editor;
//  - "Validate & save" is split into the existing Validate and Save buttons.

import { FIELD, btnCls, icon, pageHead, panel, tag } from '../ui.js';
import { escapeHtml } from '../components.js';
import type { FeatureToggleView, SecretFieldView, SkillsStatus } from '../types.js';
import { secretsPanel } from './config-secrets.js';

// CodeMirror renders its own DOM, so its chrome is styled by selector.
const EDITOR_STYLES = `
#profile-editor .cm-editor { border: 1px solid var(--border); height: clamp(24rem, 65vh, 52rem); }
#profile-editor .cm-editor.cm-focused { outline: 2px solid var(--ring); outline-offset: -1px; }
#profile-editor .cm-scroller { font-family: "Space Mono", ui-monospace, monospace; line-height: 1.55; }
#profile-editor .cm-panels { background: var(--secondary); color: var(--foreground); border-color: var(--border); }
#profile-editor .cm-search { font-size: 0.75rem; }
#profile-editor .cm-search input, #profile-editor .cm-search button { font-size: 0.75rem; }
#profile-editor .cm-tooltip { background: var(--popover); border-color: var(--border-strong); color: var(--foreground); }
`;

const ICON_BTN = 'inline-flex items-center justify-center gap-1.5 px-1.5 py-1.5 font-mono text-xs uppercase tracking-wide transition-colors hover:bg-secondary text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-40';

function catalogActions(): string {
  return `<div class="flex gap-1">
<button id="profiles-new" type="button" class="${ICON_BTN}" aria-label="New profile" title="New profile">${icon('plus')}</button>
<button id="profiles-export-all" type="button" class="${ICON_BTN}" aria-label="Export all profiles" title="Export all profiles" disabled>${icon('download')}</button>
</div>`;
}

function catalogBody(): string {
  return `<label for="profile-filter" class="mb-1 block font-mono text-xs uppercase text-muted-foreground">Filter profiles</label>
<input id="profile-filter" class="${FIELD} font-mono text-xs" type="search" placeholder="name, tool, or source" autocomplete="off" spellcheck="false" />
<p id="profiles-catalog-status" class="mt-2 text-xs text-muted-foreground" role="status">loading profiles…</p>
<div id="profiles-list" class="mt-2 max-h-[65vh] space-y-1 overflow-y-auto" role="listbox" aria-label="available profiles"></div>`;
}

function catalogPanel(): string {
  return panel({
    title: 'Profiles <span id="profiles-count" class="text-faint">0</span>',
    action: catalogActions(),
    body: catalogBody(),
    cls: 'lg:sticky lg:top-4',
  });
}

function editorTitle(): string {
  return 'Profile · <span id="profile-editor-title">no profile selected</span> <span id="profile-editor-state" class="ml-1 normal-case text-warning" hidden></span>';
}

function duplicateAction(): string {
  return `<button id="profile-duplicate" type="button" class="${ICON_BTN}" disabled>${icon('copy')}Duplicate</button>`;
}

function editorFooter(): string {
  return `<div class="mt-4 flex flex-wrap justify-end gap-2 border-t border-border pt-3">
<button id="profile-delete" type="button" class="${btnCls('danger')}" disabled>${icon('trash2')}Delete</button>
<button id="profile-reload" type="button" class="${btnCls('ghost')}" disabled>Reload</button>
<button id="profile-validate" type="button" class="${btnCls('outline')}" disabled>Validate</button>
<button id="profile-save" type="button" class="${btnCls('primary')}" disabled>Save</button>
</div>`;
}

function editorBody(): string {
  return `<div role="tablist" class="mb-4 flex gap-1 border-b border-border">
<span role="tab" aria-selected="true" class="-mb-px border-b-2 border-primary px-3 py-1.5 font-mono text-xs uppercase text-primary">YAML manifest</span>
</div>
<p id="profile-editor-status" class="font-mono text-xs text-muted-foreground">Select a profile or create a new one.</p>
<p class="mb-2 font-mono text-xs text-faint"><time id="profile-updated"></time></p>
<div id="profile-editor" class="min-w-0"></div>
<p class="mt-2 text-xs text-faint"><kbd class="font-mono text-foreground">Ctrl</kbd>/<kbd class="font-mono text-foreground">⌘</kbd> + <kbd class="font-mono text-foreground">S</kbd> saves. Unsaved changes are confirmed before leaving the editor.</p>
<p class="mt-2 text-xs text-faint">Skills: list glob patterns under <code class="font-mono text-foreground">skills:</code> in the manifest (for example <code class="font-mono text-foreground">refunds/**</code>); an empty list serves none.</p>
<p id="profile-message" class="mt-3 whitespace-pre-wrap break-words text-sm empty:hidden" role="status" aria-live="polite"></p>
<ol id="profile-validation-details" class="mt-2 list-decimal pl-6 text-xs text-destructive empty:hidden"></ol>
${editorFooter()}`;
}

function editorPanel(): string {
  return panel({ title: editorTitle(), action: duplicateAction(), body: editorBody() });
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

function findingItem(finding: NonNullable<SkillsStatus['rejections'][number]['findings']>[number]): string {
  return `<li class="mt-1 break-all"><span class="text-foreground">${escapeHtml(truncate(finding.ruleId, 80))}</span> <span class="font-mono text-[11px] uppercase text-faint">${escapeHtml(finding.severity)}</span>
<div class="font-mono text-[11px] text-faint">${escapeHtml(truncate(finding.file || '(skill)', 160))}:${escapeHtml(String(finding.line))}</div>
<pre class="mt-0.5 whitespace-pre-wrap break-all text-[11px] text-muted-foreground">${escapeHtml(truncate(finding.excerpt, 160))}</pre></li>`;
}

function skillRejectionItem(rejection: SkillsStatus['rejections'][number]): string {
  const findings = rejection.findings ?? [];
  const details = findings.length === 0
    ? ''
    : `<ul class="mt-1 list-disc pl-4">${findings.slice(0, 20).map(findingItem).join('')}</ul>`;
  return `<li class="break-all"><span class="text-foreground">${escapeHtml(rejection.path || '(unknown)')}</span> — ${escapeHtml(rejection.reason)}${details}</li>`;
}

function skillsPanel(status: SkillsStatus): string {
  if (!status.enabled) {
    return panel({
      title: 'Skills',
      cls: 'mb-4',
      body: '<p class="text-sm text-muted-foreground">Skills are <span class="text-warning">disabled</span> in this instance. A profile\'s <code class="font-mono text-primary">skills</code> globs are kept but no skills are served.</p>',
    });
  }
  const summary = status.count === 1 ? '1 skill loaded' : `${status.count} skills loaded`;
  const rejections = status.rejections.length === 0
    ? '<p class="mt-1 text-xs text-muted-foreground">No skills were rejected.</p>'
    : `<div class="mt-2"><p class="font-mono text-[11px] uppercase text-warning">Rejected</p>
<ul class="mt-1 list-disc pl-5 text-xs text-muted-foreground">${status.rejections
      .map(skillRejectionItem)
      .join('')}</ul></div>`;
  return panel({
    title: `Skills <span class="text-faint">${escapeHtml(String(status.count))}</span>`,
    cls: 'mb-4',
    body: `<p class="text-sm text-muted-foreground">${escapeHtml(summary)}. A profile's <code class="font-mono text-primary">skills</code> globs decide which of these it may use; edit them in the manifest below.</p>${rejections}`,
  });
}

const TOGGLE_SCRIPT = `(function(){
  var msg=document.getElementById('features-msg');
  function say(t){if(msg)msg.textContent=t;}
  document.querySelectorAll('[data-feature-key]').forEach(function(el){
    el.addEventListener('click',function(){
      var next=el.getAttribute('aria-checked')!=='true';
      var w=el.getAttribute('data-warning');
      if(!next&&w&&!window.confirm('Turn off?\\n\\n'+w))return;
      el.disabled=true;
      fetch('/admin/config/features/'+encodeURIComponent(el.getAttribute('data-feature-key')),{
        method:'POST',credentials:'same-origin',redirect:'manual',
        headers:{'x-splicedock-csrf':'1','content-type':'application/json'},
        body:JSON.stringify({enabled:next})
      }).then(function(r){
        if(r.type==='opaqueredirect'){say('Session expired. Reload the page and sign in again.');el.disabled=false;return;}
        if(!r.ok){say('Could not save the setting (HTTP '+r.status+').');el.disabled=false;return;}
        window.location.reload();
      }).catch(function(){say('Could not reach the gateway.');el.disabled=false;});
    });
  });
})();`;

function featureRow(f: FeatureToggleView): string {
  const on = f.enabled;
  const meta = f.updatedAt === null ? 'default' : `changed ${new Date(f.updatedAt).toISOString()} by ${f.updatedBy ?? 'unknown'}`;
  const warn = f.warning ? `<p class="mt-1 text-xs text-warning">${escapeHtml(f.warning)}</p>` : '';
  const na = f.available ? '' : ` ${tag('', 'not available here')}`;
  const switchBtn = `<button type="button" role="switch" aria-checked="${on}" aria-label="${escapeHtml(f.label)}" data-feature-key="${escapeHtml(f.key)}" data-warning="${escapeHtml(f.warning ?? '')}"${f.available ? '' : ' disabled'} class="shrink-0 border px-2 py-1 font-mono text-xs uppercase ${on ? 'border-primary text-primary' : 'border-border-strong text-muted-foreground'}">${on ? 'On' : 'Off'}</button>`;
  return `<li class="flex items-start justify-between gap-3 border-b border-border-strong py-3 last:border-b-0"><div class="min-w-0"><p class="font-semibold">${escapeHtml(f.label)}${na}</p><p class="mt-0.5 text-sm text-muted-foreground">${escapeHtml(f.description)}</p>${warn}<p class="mt-1 font-mono text-[11px] uppercase text-faint">${escapeHtml(meta)} · <code>${escapeHtml(f.key)}</code></p></div>${switchBtn}</li>`;
}

function featuresPanel(features: readonly FeatureToggleView[]): string {
  return panel({
    title: 'Features',
    cls: 'mb-4',
    body: `<p class="mb-2 text-sm text-muted-foreground">Runtime switches. Changes apply without a redeploy and persist across restarts.</p><ul>${features.map(featureRow).join('')}</ul><p id="features-msg" role="status" class="mt-2 text-sm text-destructive"></p><script>${TOGGLE_SCRIPT}</script>`,
  });
}

export interface ConfigPageInput {
  features?: readonly FeatureToggleView[];
  secrets?: readonly SecretFieldView[];
  skillsStatus?: SkillsStatus;
}

export function renderConfigPage(input: ConfigPageInput = {}): string {
  const skills = (input.features ? featuresPanel(input.features) : '') + (input.secrets ? secretsPanel(input.secrets) : '') + (input.skillsStatus ? skillsPanel(input.skillsStatus) : '');
  return `<style>${EDITOR_STYLES}</style>
<section id="profiles-page">
${pageHead('Config', 'Agent profiles: edit manifests with optimistic revision checks. YAML is validated by the server before it is saved.')}
${skills}
<div class="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
${catalogPanel()}
${editorPanel()}
</div>
<noscript><p class="mt-3 text-sm text-destructive">JavaScript is required to edit profiles.</p></noscript>
</section>
<script src="/admin/profiles-editor.js" defer></script>`;
}
