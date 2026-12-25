// Automatic approvals (/admin/approvals?status=automatic): standing grants and
// their exceptions. Modern card layout matching the SpliceDock redesign.
//
// Dynamic data is rendered only through textContent, including exception names.

import { FIELD, btnCls, icon, pageHead, panel } from '../../ui.js';

const TH = 'px-3 py-2.5 text-[12.5px] font-medium text-faint whitespace-nowrap';

const SCRIPT = `(function(){
  function fail(text){const p=document.getElementById('update-error');p.textContent=text;p.hidden=false;}
  async function post(path,body){
    let r;
    try{r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','x-splicedock-csrf':'1'},body:JSON.stringify(body)});}catch{fail('The gateway did not answer. Nothing was changed on this page.');return;}
    if(r.ok){location.reload();return;}
    const j=await r.json().catch(()=>null);
    fail(j&&j.error&&j.error.message?j.error.message:'The change was refused (HTTP '+r.status+').');
  }
  function td(text,cls){const c=document.createElement('td');c.className='px-3 py-2.5 '+(cls||'');c.textContent=text;return c;}
  function fmt(ts){return ts?new Date(ts).toISOString().slice(0,16).replace('T',' ')+' UTC':'never';}
  function rmBtn(label,onClick){const b=document.createElement('button');b.type='button';b.className='rounded-lg px-2 py-1 text-xs font-semibold text-destructive hover:bg-destructive/10';b.textContent=label;b.onclick=onClick;return b;}
  document.getElementById('revoke-all').onclick=()=>post('/api/v1/grants/all/revoke',{});
  document.getElementById('add').onsubmit=e=>{e.preventDefault();const data=new FormData(e.target);post('/api/v1/grant-exceptions',{tool:data.get('tool'),verb_path:data.get('verb_path')});};
  fetch('/api/v1/grants').then(r=>r.json()).then(view=>{
    const state=document.getElementById('state');
    state.textContent=view.enabled?'Enabled':'Off';
    state.className=view.enabled?'rounded-full border border-success/30 bg-success/15 px-2.5 py-0.5 text-xs font-semibold text-success':'rounded-full border border-border bg-secondary px-2.5 py-0.5 text-xs font-semibold text-faint';
    document.getElementById('state-note').textContent=view.enabled?'A grant ends after three days or 20 uses, whichever comes first. New approvals can then form the next one.':'Standing grants are off. Every gated operation needs a manual approval.';
    const grants=document.getElementById('grants');
    for(const g of view.data){
      const status=g.revoked_at?'revoked':g.suspended_at?'suspended':g.expires_at<=Date.now()?'expired':g.use_count>=g.use_count_max?'used up':'active';
      const row=document.createElement('tr');row.className='border-t border-border hover:bg-secondary/40';
      row.append(td(g.tool,'font-mono font-semibold text-foreground'),td(g.verb_path,'font-mono text-muted-foreground'),td([g.resource_kind,g.namespace,g.profile].filter(Boolean).join(' / ')||'—','text-muted-foreground'),td(status,'whitespace-nowrap '+(status==='active'?'font-semibold text-success':'text-faint')),td(g.use_count+'/'+g.use_count_max,'font-mono'),td(fmt(g.last_used_at),'font-mono text-xs text-faint'),td(fmt(g.expires_at),'font-mono text-xs text-faint'));
      const act=document.createElement('td');act.className='px-3 py-2.5 text-right';if(!g.revoked_at)act.append(rmBtn('Revoke',()=>post('/api/v1/grants/'+encodeURIComponent(g.id)+'/revoke',{})));row.append(act);grants.append(row);
    }
    if(!view.data.length){const r=document.createElement('tr');const c=td('No standing grants yet.','py-6 text-center text-muted-foreground');c.colSpan=8;r.append(c);grants.append(r);}
    const ex=document.getElementById('exceptions');
    for(const e of view.exceptions){const li=document.createElement('li');li.className='flex items-center justify-between gap-2 rounded-lg border border-border bg-background/60 px-3 py-2 font-mono text-xs';const s=document.createElement('span');s.textContent=e.tool+' '+e.verb_path;li.append(s,rmBtn('Remove',()=>post('/api/v1/grant-exceptions',{tool:e.tool,verb_path:e.verb_path,remove:true})));ex.append(li);}
    if(!view.exceptions.length){const li=document.createElement('li');li.className='text-sm text-muted-foreground';li.textContent='No custom exceptions.';ex.append(li);}
  }).catch(()=>{document.getElementById('state-note').textContent='Could not load grants.';});
})();`;

function grantsPanel(): string {
  return panel({
    title: 'Standing grants',
    action: `<button type="button" id="revoke-all" class="${btnCls('danger', true)}">${icon('x')}Revoke all</button>`,
    body: `<div class="overflow-x-auto"><table class="w-full text-left text-[13px]">
<thead><tr><th class="${TH}">Tool</th><th class="${TH}">Verb</th><th class="${TH}">Scope</th><th class="${TH}">Status</th><th class="${TH}">Uses</th><th class="${TH}">Last use</th><th class="${TH}">Expires</th><th class="${TH}"><span class="sr-only">Actions</span></th></tr></thead>
<tbody id="grants"></tbody></table></div>`,
  });
}

function exceptionsPanel(): string {
  return panel({
    title: 'Exceptions',
    body: `<p class="mb-3 text-xs leading-relaxed text-muted-foreground">Built-in exceptions (cannot be removed): WebAuthn strong-consent tools always require manual approval.</p>
<ul id="exceptions" class="space-y-2"></ul>
<form id="add" class="mt-4 grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_7.5rem_auto] sm:items-end lg:grid-cols-2">
  <label class="block"><span class="mb-1 block text-xs font-medium text-muted-foreground">Tool</span><input name="tool" placeholder="kubectl" required class="${FIELD}"></label>
  <label class="block"><span class="mb-1 block text-xs font-medium text-muted-foreground">Verb</span><input name="verb_path" value="*" required class="${FIELD}"></label>
  <button type="submit" class="${btnCls('outline')} justify-center lg:col-span-2">${icon('plus')}Add</button>
</form>`,
  });
}

/** Inner body for the automatic approvals tab; the caller wraps it in the layout. */
export function renderAutomaticApprovals(): string {
  return `${pageHead('Automatic approvals', 'Standing grants let repeat operations through without asking again.', '<span id="state" class="rounded-full border border-border bg-secondary px-2.5 py-0.5 text-xs font-semibold text-faint">…</span>')}
<p id="state-note" class="mb-4 text-sm text-muted-foreground"></p>
<p id="update-error" role="alert" hidden class="mb-4 border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive"></p>
<div class="grid gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] lg:items-start">
${grantsPanel()}
${exceptionsPanel()}
</div>
<script>${SCRIPT}</script>`;
}
