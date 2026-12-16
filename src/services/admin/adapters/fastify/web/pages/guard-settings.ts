// Guard Settings page (/admin/guard/settings): security runtime switches
// (Dockwatch enforcement, etc.) and security API keys (URLhaus, shared LLM Judge).
//
// Posts to the existing /admin/config/features/:key and /admin/config/secrets/:id
// endpoints so API contracts and audit logging remain unchanged.

import { escapeHtml } from '../components.js';
import type { FeatureToggleView, SecretFieldView } from '../types.js';
import { icon, pageHead, panel, tag } from '../ui.js';
import { secretsPanel } from './config-secrets.js';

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
  const na = f.available ? '' : ` ${tag('', 'not available here')}`;
  const tipId = f.warning ? `feature-warn-${escapeHtml(f.key.replace(/[^a-zA-Z0-9_-]/g, '-'))}` : '';
  const warnIcon = !on && f.warning ? icon('alertTriangle', 'size-3.5 text-warning') : '';
  const switchBtn = `<button type="button" role="switch" aria-checked="${on}" aria-label="${escapeHtml(f.label)}"${tipId ? ` aria-describedby="${tipId}"` : ''} data-feature-key="${escapeHtml(f.key)}" data-warning="${escapeHtml(f.warning ?? '')}"${f.available ? '' : ' disabled'} class="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors disabled:opacity-40 ${on ? 'border-success/40 bg-success/15 text-success hover:border-success' : 'border-border-strong bg-secondary text-muted-foreground hover:border-foreground/50 hover:text-foreground'}"><span class="size-1.5 rounded-full ${on ? 'bg-success' : 'bg-faint'}" aria-hidden="true"></span><span>${on ? 'On' : 'Off'}</span>${warnIcon}</button>`;
  const switchWithTip = f.warning
    ? `<span class="group relative inline-flex shrink-0 items-center">${switchBtn}<span id="${tipId}" role="tooltip" class="pointer-events-none invisible absolute bottom-full right-0 z-50 mb-2 w-72 max-w-[80vw] rounded-[3px] border border-warning/60 bg-popover p-2.5 text-left font-sans text-xs normal-case leading-relaxed tracking-normal text-muted-foreground opacity-0 transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"><span class="flex items-center gap-1.5 font-semibold text-warning">${icon('alertTriangle', 'size-3.5 shrink-0')}${on ? 'If turned off' : 'Protection is off'}</span><span class="mt-1 block text-foreground">${escapeHtml(f.warning)}</span></span></span>`
    : switchBtn;
  return `<li class="flex items-start justify-between gap-3 border-b border-border py-3.5 last:border-b-0"><div class="min-w-0"><p class="text-[15px] font-semibold text-foreground">${escapeHtml(f.label)}${na}</p><p class="mt-0.5 text-sm text-muted-foreground">${escapeHtml(f.description)}</p><p class="mt-1 font-mono text-[11px] text-faint">${escapeHtml(meta)} · <code>${escapeHtml(f.key)}</code></p></div>${switchWithTip}</li>`;
}

export function renderFeaturesPanel(features: readonly FeatureToggleView[]): string {
  return panel({
    title: 'Security switches',
    cls: 'mb-4',
    body: `<p class="mb-2 text-sm text-muted-foreground">Runtime enforcement toggles. Changes apply without a redeploy and persist across restarts.</p><ul>${features.map(featureRow).join('')}</ul><p id="features-msg" role="status" class="mt-2 text-sm text-destructive empty:hidden"></p><script>${TOGGLE_SCRIPT}</script>`,
  });
}

export interface GuardSettingsPageInput {
  features?: readonly FeatureToggleView[];
  secrets?: readonly SecretFieldView[];
}

export function renderGuardSettingsPage(input: GuardSettingsPageInput = {}): string {
  const parts: string[] = [];
  if (input.features) parts.push(renderFeaturesPanel(input.features));
  if (input.secrets) parts.push(secretsPanel(input.secrets));
  const content =
    parts.length > 0
      ? parts.join('')
      : panel({
          title: 'Guard settings',
          body: '<p class="text-sm text-muted-foreground">No runtime Guard toggles or API keys are configured on this gateway.</p>',
        });

  return `${pageHead('Guard settings', 'Runtime security enforcement switches and API keys for threat feeds and LLM judges.')}
${content}`;
}
