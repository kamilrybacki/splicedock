// Guard → changes after text from outside (ADR 0024): what the switch does now, the calls that waited or would have, and for each
// MCP server its tools and the question that only a person can answer.

import type { OutsideTextCount, OutsideTextMode, OutsideTextServer, OutsideTextTool } from '../../routes/outside-text.js';
import { visible, escapeHtml } from '../components.js';
import { formatNumber, formatRelativeTime } from '../format.js';
import { btn, icon, panel, tag } from '../ui.js';

/** The counts on the page are for so many days. */
export const COUNTED_DAYS = 30;

export interface OutsideTextView {
  readonly mode: OutsideTextMode;
  readonly counts: readonly OutsideTextCount[];
  readonly servers: readonly OutsideTextServer[];
}

const SHOWN_COUNTS = 8;
const NOTE = 'text-sm text-muted-foreground';
const LINK = 'text-primary hover:underline';
const HEAD = 'mt-5 mb-1.5 text-sm font-semibold text-foreground';
const MONO = 'break-all font-mono text-xs font-semibold';

/** Where a page can link to. The name comes from the configuration. */
const idOf = (name: string): string => `tools-of-${name}`;
const changingOf = (server: OutsideTextServer): number => server.tools.filter((tool) => tool.changes).length;
const tools = (n: number): string => `${formatNumber(n)} tool${n === 1 ? '' : 's'}`;
const calls = (n: number): string => `${formatNumber(n)} call${n === 1 ? '' : 's'}`;

function countsOf(counts: readonly OutsideTextCount[]): string {
  if (counts.length === 0) return `<p class="${NOTE}">There was no such call in the last ${COUNTED_DAYS} days.</p>`;
  const did = { counted: 'would have waited', held: 'waited for a person', script: 'ran in a script that had read the text itself' } as const;
  const rows = counts.slice(0, SHOWN_COUNTS).map(({ source, tool, kind, calls: n }) => `<li class="py-1.5"><span class="${MONO}">${visible(tool)}</span> <span class="${NOTE}">after text from</span> <span class="${MONO}">${visible(source)}</span><span class="block ${NOTE}">${calls(n)} ${did[kind]}</span></li>`);
  const left = counts.length - rows.length;
  return `<ul class="divide-y divide-border">${rows.join('')}</ul>${left > 0 ? `<p class="mt-1 text-xs text-faint">${left} more with fewer calls.</p>` : ''}`;
}

function toolBox({ name, changes, approved, contradicts }: OutsideTextTool, some: boolean): string {
  const tags = `${!approved && some ? ` ${tag('', 'new')}` : ''}${contradicts ? ` ${tag(approved ? '' : 'degraded', 'says it only reads')}` : ''}`;
  return `<li class="break-inside-avoid"><label class="flex min-h-8 cursor-pointer flex-wrap items-center gap-2 py-0.5"><input type="checkbox" class="accent-primary" data-outside-tool="${escapeHtml(name)}"${changes ? ' checked' : ''}><span class="${MONO}">${visible(name)}</span>${tags}</label></li>`;
}

function question({ name, outsideText, configured }: OutsideTextServer): string {
  if (configured) return `<p class="${NOTE}">The configuration says that it returns ${outsideText ? '' : 'no '}text that others have written (<code>outside_text</code>).</p>`;
  const choice = (value: boolean, label: string): string =>
    `<label class="inline-flex min-h-8 cursor-pointer items-center gap-2 text-sm"><input type="radio" class="accent-primary" name="${escapeHtml(`outside-${name}`)}" value="${value ? 'yes' : 'no'}"${outsideText === value ? ' checked' : ''}> ${label}</label>`;
  return `<fieldset><legend class="text-sm font-semibold text-foreground">Does this server return text that others have written, such as mails, web pages or issues?</legend>
<div class="mt-1 flex gap-5">${choice(true, 'Yes')}${choice(false, 'No')}</div>${outsideText === null ? '<p class="text-xs text-faint">Nobody has said yet. Until then it counts as a yes.</p>' : ''}</fieldset>`;
}

/** Who has said something about the tools, and what is new since then. While changes are held, a guess is not enough. */
function confirmed({ tools: all, updatedAt, updatedBy }: OutsideTextServer, holds: boolean, now: number): string {
  const fresh = all.filter((tool) => !tool.approved).length;
  if (updatedBy === null || fresh === all.length) return `Nobody has confirmed this list.${holds ? ' Until then each of its tools counts as a change.' : ''}`;
  const last = `${visible(updatedBy)} ${escapeHtml(formatRelativeTime(updatedAt, now))}`;
  if (fresh === 0) return `Confirmed by ${last}.`;
  const [is, count] = fresh === 1 ? ['is', 'counts'] : ['are', 'count'];
  return `${tools(fresh)} ${is} new since the last answer of ${last}${holds ? ` and ${count} as a change until you save` : ''}.`;
}

function serverBox(server: OutsideTextServer, holds: boolean, now: number): string {
  const { name, subjectKey, subjectDigest, outsideText } = server;
  const approved = server.tools.filter((tool) => tool.approved).length;
  const fresh = server.tools.length - approved;
  const group = (label: string, changes: boolean): string => {
    const own = server.tools.filter((tool) => tool.changes === changes).sort((a, b) => a.name.localeCompare(b.name));
    return own.length === 0 ? '' : `<p class="mt-2 text-xs text-faint">${label} (${formatNumber(own.length)})</p><ul class="sm:columns-2">${own.map((tool) => toolBox(tool, approved > 0)).join('')}</ul>`;
  };
  const tags = [
    outsideText === null ? tag('degraded', 'not answered') : outsideText ? tag('', 'text from outside') : '',
    approved > 0 && fresh > 0 ? tag('degraded', `${formatNumber(fresh)} new`) : '',
    server.tools.some((tool) => tool.contradicts && !tool.approved) ? tag('degraded', 'contradiction') : '',
  ].join(' ');
  return `<details id="${escapeHtml(idOf(name))}" class="group scroll-mt-20 border-t border-border">
<summary class="flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 py-2.5">${icon('chevronRight', 'size-4 shrink-0 text-faint transition-transform group-open:rotate-90')}<span class="break-all font-mono text-sm font-semibold">${visible(name)}</span><span class="${NOTE}">${changingOf(server)} of ${tools(server.tools.length)} change something</span>${tags}</summary>
<form data-outside-form data-subject-key="${escapeHtml(subjectKey)}" data-subject-digest="${escapeHtml(subjectDigest)}" class="pb-4">
${question(server)}
<fieldset class="mt-3"><legend class="text-sm font-semibold text-foreground">Which of its tools change something?</legend>
<p class="text-xs text-faint">A tick means that it does. Where nobody has said, this is a guess from the name, the description and the parameters, and in doubt a tool counts as a change.</p>
${group('Change something', true)}${group('Only read', false)}</fieldset>
<div class="mt-3 flex flex-wrap items-center gap-3">${btn('Save', { type: 'submit' })}<span class="text-xs text-faint">${confirmed(server, holds, now)}</span></div>
<p data-outside-msg role="status" class="mt-2 text-sm text-destructive empty:hidden"></p>
</form></details>`;
}

const SCRIPT = `(function(){
  function open(){
    var id='';
    try{id=decodeURIComponent(window.location.hash.slice(1));}catch(e){}
    var box=id&&document.getElementById(id);
    if(box&&box.tagName==='DETAILS'){box.open=true;box.scrollIntoView();}
  }
  open();
  window.addEventListener('hashchange',open);
  document.querySelectorAll('[data-outside-form]').forEach(function(form){
    var msg=form.querySelector('[data-outside-msg]');
    var save=form.querySelector('button[type=submit]');
    function say(t){if(msg)msg.textContent=t;save.disabled=false;}
    form.addEventListener('submit',function(event){
      event.preventDefault();
      var body={subject_key:form.getAttribute('data-subject-key'),subject_digest:form.getAttribute('data-subject-digest'),changing:[]};
      form.querySelectorAll('[data-outside-tool]').forEach(function(box){if(box.checked)body.changing.push(box.getAttribute('data-outside-tool'));});
      var answer=form.querySelector('input[type=radio]:checked');
      if(answer)body.outside_text=answer.value==='yes';
      save.disabled=true;
      fetch('/admin/dockwatch/outside-text',{
        method:'POST',credentials:'same-origin',redirect:'manual',
        headers:{'content-type':'application/json','x-splicedock-csrf':'1'},body:JSON.stringify(body)
      }).then(function(r){
        if(r.type==='opaqueredirect'){say('Session expired. Reload the page and sign in again.');return;}
        if(r.ok){window.location.hash=encodeURIComponent(form.parentElement.id);window.location.reload();return;}
        return r.json().catch(function(){return {};}).then(function(j){say(j&&j.error&&j.error.message?j.error.message:'Could not save the answers (HTTP '+r.status+').');});
      }).catch(function(){say('Could not reach the gateway.');});
    });
  });
})();`;

/** `view` is absent when it could not be read. */
export function renderOutsideTextPanel(view: OutsideTextView | undefined, now: number): string {
  const title = 'Changes after text from outside';
  if (view === undefined) return panel({ title, cls: 'mb-4', body: `<p class="font-semibold text-destructive">Unavailable</p><p class="mt-1 ${NOTE}">Could not read which tools change something.</p>` });
  const { mode, counts, servers } = view;
  const holds = mode === 'holding';
  const settings = `<a class="${LINK}" href="/admin/guard/settings">Guard settings</a>`;
  const rule = {
    off: `would be counted here. MCP guard is switched off in the ${settings}, so nothing is.`,
    counting: `is counted here and runs. When you know these numbers and have confirmed the lists below, you can let such calls wait for you in the ${settings}.`,
    holding: `waits under <a class="${LINK}" href="/admin/approvals">Approvals</a>. You can switch that off in the ${settings}.`,
  }[mode];
  const state = { off: tag('off', 'guard is off'), counting: tag('audit', 'only counted'), holding: tag('held', 'waiting is on') }[mode];
  const weight = (server: OutsideTextServer): number => (server.outsideText === null ? 0 : 1);
  const sorted = [...servers].sort((a, b) => weight(a) - weight(b) || a.name.localeCompare(b.name));
  return panel({
    title, cls: 'mb-4', action: state,
    body: `<p class="${NOTE}">A mail, a web page or an issue can contain an order, and the agent that reads it has other tools at hand to carry it out. So for a while after such a text, by default an hour, each call that changes something ${rule}</p>
<h3 class="${HEAD}">Last ${COUNTED_DAYS} days</h3>${countsOf(counts)}
<h3 class="${HEAD}">MCP servers</h3>${sorted.length === 0 ? `<p class="${NOTE}">No server has been seen yet.</p>` : sorted.map((server) => serverBox(server, holds, now)).join('')}
<p class="mt-3 text-xs text-faint">Of your own tools the configuration says it: <code>outside_text</code>, <code>read_only</code>, the method of an <code>http</code> tool and the arguments of a command.</p><script>${SCRIPT}</script>`,
  });
}

/** For a server that waits for approval: what is known about its tools, and where to correct it. */
export function aboutTools(server: OutsideTextServer | undefined): string {
  if (server === undefined || server.tools.length === 0) return '';
  const open = server.outsideText === null ? ' Nobody has said yet whether it returns text that others have written.' : '';
  return `<p class="mt-2 ${NOTE}">${changingOf(server)} of ${tools(server.tools.length)} change something.${open} <a class="${LINK}" href="#${escapeHtml(encodeURIComponent(idOf(server.name)))}">Look at the list</a> before you approve, because that confirms it.</p>`;
}
