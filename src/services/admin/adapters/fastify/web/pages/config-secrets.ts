// Config → API keys: write-only operator secrets. The page never receives a stored value, only
// where the effective one comes from; the input is cleared as soon as it is submitted.
import { FIELD, btnCls, panel, tag } from '../ui.js';
import { escapeHtml } from '../components.js';
import type { SecretFieldView } from '../types.js';

const SECRET_SCRIPT = `(function(){
  var msg=document.getElementById('secrets-msg');
  function say(t){if(msg)msg.textContent=t;}
  function call(id,method,body,done){
    var headers={'x-splicedock-csrf':'1'};
    if(body!==undefined)headers['content-type']='application/json';
    fetch('/admin/config/secrets/'+encodeURIComponent(id),{
      method:method,credentials:'same-origin',redirect:'manual',
      headers:headers,
      body:body
    }).then(function(r){
      if(r.type==='opaqueredirect'){say('Session expired. Reload the page and sign in again.');return;}
      if(r.status===400&&method==='PUT'){say('Rejected: 4-256 printable characters, no spaces.');return;}
      if(!r.ok){say('Could not save the key (HTTP '+r.status+').');return;}
      done();
    }).catch(function(){say('Could not reach the gateway.');});
  }
  document.querySelectorAll('[data-secret-save]').forEach(function(b){
    b.addEventListener('click',function(){
      var id=b.getAttribute('data-secret-save');
      var input=document.querySelector('[data-secret-input="'+id+'"]');
      var v=input.value.trim();
      if(!v){say('Enter a key first.');return;}
      input.value='';
      call(id,'PUT',JSON.stringify({value:v}),function(){window.location.reload();});
    });
  });
  document.querySelectorAll('[data-secret-clear]').forEach(function(b){
    b.addEventListener('click',function(){
      var id=b.getAttribute('data-secret-clear');
      if(!window.confirm('Remove the stored key?'))return;
      call(id,'DELETE',undefined,function(){window.location.reload();});
    });
  });
})();`;

function stateTag(f: SecretFieldView): string {
  switch (f.state) {
    case 'env': return tag('ok', 'set by env (overrides)');
    case 'ui': return tag('ok', 'set in UI');
    case 'unreadable': return tag('down', 'stored key unreadable, re-enter');
    default: return tag('down', 'No auth key — feed idle');
  }
}

function stateNote(f: SecretFieldView): string {
  const env = `<code class="font-mono text-primary">${escapeHtml(f.envName)}</code>`;
  if (f.state === 'env') {
    return `<p class="mt-1 text-xs text-warning">The ${env} environment variable is set and env wins: a key saved here is stored but not used until the variable is removed.</p>`;
  }
  if (f.uiStored === 'unreadable') {
    return '<p class="mt-1 text-xs text-warning">The stored key cannot be decrypted (the admin token changed?). The feed stays idle until you enter it again.</p>';
  }
  return `<p class="mt-1 text-xs text-muted-foreground">Alternatively set ${env}; the environment variable takes precedence.</p>`;
}

function secretRow(f: SecretFieldView): string {
  const meta = f.updatedAt === null ? '' : `<p class="mt-1 font-mono text-[11px] uppercase text-faint">changed ${escapeHtml(new Date(f.updatedAt).toISOString())} by ${escapeHtml(f.updatedBy ?? 'unknown')}</p>`;
  const dis = f.available ? '' : ' disabled';
  const na = f.available ? '' : ` ${tag('', 'not available here')}`;
  const id = escapeHtml(f.id);
  return `<li class="border-b border-border-strong py-3 last:border-b-0"><p class="font-semibold">${escapeHtml(f.label)}${na} ${stateTag(f)}</p><p class="mt-0.5 text-sm text-muted-foreground">${escapeHtml(f.description)}</p>${stateNote(f)}${meta}<div class="mt-2 flex flex-wrap items-center gap-2"><input type="password" autocomplete="off" spellcheck="false" maxlength="256" placeholder="API key (write-only)" aria-label="${escapeHtml(f.label)}" data-secret-input="${id}"${dis} class="${FIELD} max-w-sm"><button type="button" data-secret-save="${id}"${dis} class="${btnCls('primary')}">Save</button><button type="button" data-secret-clear="${id}"${f.uiStored === 'none' ? ' disabled' : dis} class="${btnCls('danger')}">Clear</button></div></li>`;
}

export function secretsPanel(fields: readonly SecretFieldView[]): string {
  if (fields.length === 0) return '';
  return panel({
    title: 'API keys',
    cls: 'mb-4',
    body: `<p class="mb-2 text-sm text-muted-foreground">Write-only: a saved key is encrypted at rest, never shown again, and replaces the previous one on the next fetch without a restart.</p><ul>${fields.map(secretRow).join('')}</ul><p id="secrets-msg" role="status" class="mt-2 text-sm text-destructive"></p><script>${SECRET_SCRIPT}</script>`,
  });
}
