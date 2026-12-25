// Contents viewer + Withdraw for a served skill row.
//
// The server renders only an empty shell (escaped path in a data attribute); the
// script fetches the file list when a row is first expanded and the file body when
// a file is clicked. Everything fetched is written with textContent, never parsed as
// HTML. Failures show a fixed message, never the response body.

import { btn, icon } from '../ui.js';
import { escapeHtml } from '../components.js';
import type { SkillsCatalogServed } from '../types.js';

export interface SkillsContentsFeatures {
  /** The read-only Contents viewer is wired. */
  contents: boolean;
  /** Paths of the skills with a (recoverable) Withdraw action. */
  withdraw: ReadonlySet<string>;
}

export function contentsShell(skill: SkillsCatalogServed): string {
  return `<div data-contents data-skill-path="${escapeHtml(skill.path)}">
<div class="font-mono text-[11px] uppercase tracking-wider text-faint">Contents</div>
<div class="mt-1 grid gap-2 sm:grid-cols-[minmax(0,220px)_minmax(0,1fr)]">
<ul data-contents-files class="max-h-72 overflow-auto border border-border bg-background font-mono text-xs"><li class="p-2 text-faint">Loading…</li></ul>
<pre data-contents-view class="max-h-72 overflow-auto whitespace-pre-wrap break-words border border-border bg-background p-2 font-mono text-xs text-foreground">Select a file.</pre>
</div>
<p data-contents-more hidden class="mt-1 font-mono text-[11px] text-faint"></p>
</div>`;
}

export function withdrawButton(skill: SkillsCatalogServed): string {
  return btn(`${icon('trash2')}<span data-withdraw-label>Withdraw</span>`, {
    variant: 'outline',
    attrs: `data-withdraw="${escapeHtml(skill.path)}" data-withdraw-name="${escapeHtml(skill.name)}"`,
  });
}

const CONTENTS_JS = `(function () {
  var NOTICE = { binary: 'Binary file, not shown.', too_large: 'File too large to show here.' };
  function text(el, value) { el.textContent = value; }
  function getJson(url) {
    return fetch(url, { credentials: 'same-origin', redirect: 'manual', headers: { accept: 'application/json' } })
      .then(function (res) { if (res.type === 'opaqueredirect') throw new Error('session'); return res.json().then(function (b) { return { ok: res.ok, body: b }; }); });
  }
  function showFile(root, button) {
    var view = root.querySelector('[data-contents-view]');
    var path = root.getAttribute('data-skill-path') || '';
    var file = button.getAttribute('data-file') || '';
    text(view, 'Loading…');
    getJson('/admin/skills/file?path=' + encodeURIComponent(path) + '&file=' + encodeURIComponent(file)).then(function (r) {
      if (!r.ok || !r.body || !r.body.ok) { text(view, 'Could not read this file.'); return; }
      text(view, r.body.kind === 'text' ? r.body.text : (NOTICE[r.body.kind] || 'Not shown.'));
    }, function () { text(view, 'Could not read this file.'); });
  }
  function load(root) {
    if (root.getAttribute('data-loaded')) return;
    root.setAttribute('data-loaded', '1');
    var list = root.querySelector('[data-contents-files]');
    var more = root.querySelector('[data-contents-more]');
    var path = root.getAttribute('data-skill-path') || '';
    getJson('/admin/skills/files?path=' + encodeURIComponent(path)).then(function (r) {
      list.textContent = '';
      if (!r.ok || !r.body || !r.body.ok) { root.removeAttribute('data-loaded'); var li = document.createElement('li'); li.className = 'p-2 text-warning'; text(li, 'Could not list files.'); list.appendChild(li); return; }
      r.body.files.forEach(function (f) {
        var li = document.createElement('li'); var b = document.createElement('button');
        b.type = 'button'; b.className = 'block w-full truncate px-2 py-1 text-left hover:bg-secondary'; b.setAttribute('data-file', f.path); text(b, f.path); b.title = f.path;
        li.appendChild(b); list.appendChild(li);
      });
      if (r.body.more > 0) { text(more, '+' + r.body.more + ' more not shown'); more.removeAttribute('hidden'); }
      var first = list.querySelector('button'); if (first) showFile(root, first);
    }, function () { root.removeAttribute('data-loaded'); list.textContent = ''; var li = document.createElement('li'); li.className = 'p-2 text-warning'; text(li, 'Could not list files.'); list.appendChild(li); });
  }
  document.addEventListener('toggle', function (event) {
    var details = event.target;
    if (!details || !details.open || !details.querySelector) return;
    var root = details.querySelector('[data-contents]');
    if (root) load(root);
  }, true);
  document.addEventListener('click', function (event) {
    var target = event.target;
    var fileButton = target && target.closest ? target.closest('[data-contents-files] button') : null;
    if (fileButton) { var root = fileButton.closest('[data-contents]'); if (root) showFile(root, fileButton); }
  });
})();`;

const WITHDRAW_JS = `(function () {
  document.addEventListener('click', function (event) {
    var target = event.target;
    var w = target && target.closest ? target.closest('[data-withdraw]') : null;
    if (!w) return;
    var name = w.getAttribute('data-withdraw') || '';
    var label = w.querySelector('[data-withdraw-label]');
    function done(msg) { if (label) label.textContent = msg; w.disabled = false; }
    if (!window.confirm('Withdraw "' + (w.getAttribute('data-withdraw-name') || name) + '"? It is moved to .trash and stops being served; it can be restored from the volume.')) return;
    w.disabled = true; if (label) label.textContent = 'Withdrawing…';
    fetch('/admin/skills/withdraw', { method: 'POST', credentials: 'same-origin', redirect: 'manual', headers: { 'content-type': 'application/json', 'x-splicedock-csrf': '1' }, body: JSON.stringify({ name: name }) })
      .then(function (res) {
        if (res.type === 'opaqueredirect') { done('Session expired'); return; }
        if (res.ok) { window.location.reload(); return; }
        done('Withdraw failed (' + res.status + ')');
      }, function () { done('Withdraw failed'); });
  });
})();`;

/** The inline script for the wired features only; empty when neither is on. */
export function contentsScript(features: SkillsContentsFeatures): string {
  return [features.contents ? CONTENTS_JS : '', features.withdraw.size > 0 ? WITHDRAW_JS : ''].filter(Boolean).join('\n');
}
