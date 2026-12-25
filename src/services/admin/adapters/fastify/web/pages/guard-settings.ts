// Guard Settings page (/admin/guard/settings): security runtime switches
// (Dockwatch enforcement, etc.) and security API keys (URLhaus, shared LLM Judge).
//
// Posts to the existing /admin/config/features/:key and /admin/config/secrets/:id
// endpoints so API contracts and audit logging remain unchanged.

import { escapeHtml } from '../components.js';
import type { FeatureToggleView, ScanPolicyView, SecretFieldView } from '../types.js';
import { FIELD, btn, icon, pageHead, panel, tag } from '../ui.js';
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
  // A switch that cannot act on this gateway protects nothing, whatever its stored value.
  const on = f.enabled && f.available;
  const label = f.available ? (on ? 'On' : 'Off') : 'Not running';
  const meta = f.updatedAt === null ? 'default' : `changed ${new Date(f.updatedAt).toISOString()} by ${f.updatedBy ?? 'unknown'}`;
  const na = f.available ? '' : ` ${tag('', 'not available here')}`;
  const tipId = f.warning ? `feature-warn-${escapeHtml(f.key.replace(/[^a-zA-Z0-9_-]/g, '-'))}` : '';
  const warnIcon = !on && f.warning ? icon('alertTriangle', 'size-3.5 text-warning') : '';
  const switchBtn = `<button type="button" role="switch" aria-checked="${on}" aria-label="${escapeHtml(f.label)}"${tipId ? ` aria-describedby="${tipId}"` : ''} data-feature-key="${escapeHtml(f.key)}" data-warning="${escapeHtml(f.warning ?? '')}"${f.available ? '' : ' disabled'} class="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors disabled:opacity-40 ${on ? 'border-success/40 bg-success/15 text-success hover:border-success' : 'border-border-strong bg-secondary text-muted-foreground hover:border-foreground/50 hover:text-foreground'}"><span class="size-1.5 rounded-full ${on ? 'bg-success' : 'bg-faint'}" aria-hidden="true"></span><span>${label}</span>${warnIcon}</button>`;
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

const JUDGE_CONN_SCRIPT = `(function(){
  var saveBtn=document.getElementById('gs-judge-save');
  var clearBtn=document.getElementById('gs-judge-clear');
  var urlInput=document.getElementById('gs-judge-base-url');
  var modelInput=document.getElementById('gs-judge-model');
  var msg=document.getElementById('gs-judge-msg');
  if(!saveBtn||!urlInput||!modelInput)return;
  function say(text,ok){
    if(!msg)return;
    msg.className='mt-2 text-xs font-medium empty:hidden '+(ok?'text-success':'text-destructive');
    msg.textContent=text;
  }
  function submit(baseUrl,model){
    saveBtn.disabled=true;
    if(clearBtn)clearBtn.disabled=true;
    say('',true);
    fetch('/admin/dockwatch/scan-policy',{credentials:'same-origin',redirect:'manual'})
      .then(function(r){
        if(r.type==='opaqueredirect'){throw new Error('Session expired. Reload the page and sign in again.');}
        if(!r.ok){throw new Error('Could not load current judge settings (HTTP '+r.status+').');}
        return r.json();
      })
      .then(function(view){
        var pol=view&&view.policy?view.policy:null;
        if(!pol||!pol.judge){throw new Error('Judge policy is unavailable on this gateway.');}
        var nextJudge=Object.assign({},pol.judge);
        if(baseUrl!==''){nextJudge.baseUrl=baseUrl;}else{delete nextJudge.baseUrl;}
        if(model!==''){nextJudge.model=model;}else{delete nextJudge.model;}
        var payload=Object.assign({},pol,{judge:nextJudge});
        return fetch('/admin/dockwatch/scan-policy',{
          method:'PUT',credentials:'same-origin',redirect:'manual',
          headers:{'x-splicedock-csrf':'1','content-type':'application/json'},
          body:JSON.stringify(payload)
        });
      })
      .then(function(r){
        if(r.type==='opaqueredirect'){throw new Error('Session expired. Reload the page and sign in again.');}
        return r.json().catch(function(){return {};}).then(function(j){
          if(!r.ok){
            var details=j&&j.error&&Array.isArray(j.error.details)&&j.error.details.length?': '+j.error.details.join('; '):'';
            var m=(j&&j.error&&j.error.message?j.error.message:'Could not save (HTTP '+r.status+')')+details;
            throw new Error(m);
          }
          window.location.reload();
        });
      })
      .catch(function(err){
        saveBtn.disabled=false;
        if(clearBtn)clearBtn.disabled=false;
        say(err&&err.message?err.message:'Could not save judge endpoint.',false);
      });
  }
  saveBtn.addEventListener('click',function(){
    submit(urlInput.value.trim(),modelInput.value.trim());
  });
  if(clearBtn){
    clearBtn.addEventListener('click',function(){
      if(!window.confirm('Clear the saved OpenAI-compatible Base URL and default model?'))return;
      urlInput.value='';
      modelInput.value='';
      submit('','');
    });
  }
})();`;

function judgeStatusTag(judge: ScanPolicyView['judge']): string {
  if (judge.source === 'env') return tag('healthy', 'env');
  if (judge.source === 'panel' && judge.configured) return tag('healthy', 'configured');
  return tag('degraded', 'not configured');
}

export function renderJudgeConnectionPanel(scan: ScanPolicyView): string {
  const j = scan.policy.judge;
  const baseUrl = escapeHtml(j.baseUrl ?? '');
  const model = escapeHtml(j.model ?? '');
  const envNote =
    scan.judge.source === 'env'
      ? '<p class="mb-3 text-xs text-warning">An environment variable endpoint is active and takes precedence over values saved here.</p>'
      : '';
  const body = `<p class="mb-3 text-sm text-muted-foreground">Shared OpenAI-compatible endpoint (<code>/chat/completions</code>) used by Skill Scan, MCP Guard, and Code Mode Judge. Uses the Shared LLM judge API key below.</p>
${envNote}
<div id="llm-judge-connection" class="grid gap-3 sm:grid-cols-2">
  <div>
    <label for="gs-judge-base-url" class="mb-1 block font-mono text-[11px] uppercase text-faint">OpenAI-compatible Base URL</label>
    <input id="gs-judge-base-url" type="text" value="${baseUrl}" maxlength="300" placeholder="https://api.openai.com/v1" autocomplete="off" spellcheck="false" class="${FIELD} font-mono text-xs">
    <p class="mt-1 text-[11px] text-faint">HTTPS endpoint (or http://localhost for local Ollama/vLLM), e.g. OpenRouter, LiteLLM, OpenAI.</p>
  </div>
  <div>
    <label for="gs-judge-model" class="mb-1 block font-mono text-[11px] uppercase text-faint">Default model</label>
    <input id="gs-judge-model" type="text" value="${model}" maxlength="120" placeholder="e.g. gpt-4.1-mini" autocomplete="off" spellcheck="false" class="${FIELD} font-mono text-xs">
    <p class="mt-1 text-[11px] text-faint">Shared default model across all LLM judge planes.</p>
  </div>
</div>
<div class="mt-3 flex flex-wrap items-center justify-end gap-2">
  ${btn('Clear', { variant: 'ghost', attrs: 'id="gs-judge-clear"' })}
  ${btn('Save connection', { variant: 'primary', attrs: 'id="gs-judge-save"' })}
</div>
<p id="gs-judge-msg" role="status" aria-live="polite" class="mt-2 text-xs empty:hidden"></p>
<script>${JUDGE_CONN_SCRIPT}</script>`;
  return panel({
    title: 'Shared LLM judge endpoint',
    action: judgeStatusTag(scan.judge),
    cls: 'mb-4',
    body,
  });
}

export interface GuardSettingsPageInput {
  features?: readonly FeatureToggleView[];
  secrets?: readonly SecretFieldView[];
  judge?: ScanPolicyView;
}

export function renderGuardSettingsPage(input: GuardSettingsPageInput = {}): string {
  const parts: string[] = [];
  if (input.features) parts.push(renderFeaturesPanel(input.features));
  if (input.judge) parts.push(renderJudgeConnectionPanel(input.judge));
  if (input.secrets) parts.push(secretsPanel(input.secrets));
  const content =
    parts.length > 0
      ? parts.join('')
      : panel({
          title: 'Guard settings',
          body: '<p class="text-sm text-muted-foreground">No runtime Guard toggles or API keys are configured on this gateway.</p>',
        });

  return `${pageHead('Guard settings', 'Runtime security enforcement switches, OpenAI-compatible LLM judge endpoint, and API keys.')}
${content}`;
}
