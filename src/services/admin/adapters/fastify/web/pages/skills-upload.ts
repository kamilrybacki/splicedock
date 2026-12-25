// Upload panel for the Skills page. Rendered only when the gateway enables
// skills.upload. The browser picks a skill folder, the script strips the leading
// folder segment once, base64-encodes each file in chunks and POSTs JSON.
//
// Server text (error messages, finding excerpts) is only ever written with
// textContent; nothing from a response is parsed as HTML.

import { btn, icon, panel } from '../ui.js';
import { escapeHtml } from '../components.js';
import { formatBytes } from './skills-format.js';

export interface SkillsUploadLimits {
  maxFiles: number;
  maxTotalBytes: number;
}

// 32766 = 3 * 10922: a multiple of 3 so independently encoded chunks concatenate
// into one valid base64 string. Chunks keep String.fromCharCode.apply within the
// engine argument limit.
export const UPLOAD_SCRIPT = `(function () {
  var input = document.getElementById('skills-upload-files');
  var replace = document.getElementById('skills-upload-replace');
  var submit = document.getElementById('skills-upload-submit');
  var status = document.getElementById('skills-upload-status');
  var result = document.getElementById('skills-upload-result');
  var selected = document.getElementById('skills-upload-selected');
  if (!input || !replace || !submit || !status || !result) return;
  var CHUNK = 32766;
  var maxFiles = Number(input.getAttribute('data-max-files')) || 0;
  var maxBytes = Number(input.getAttribute('data-max-bytes')) || 0;

  function clearResult() { while (result.firstChild) result.removeChild(result.firstChild); }
  function line(text, cls) {
    var el = document.createElement('p');
    el.className = cls || 'text-xs text-muted-foreground break-words';
    el.textContent = text;
    result.appendChild(el);
    return el;
  }
  function human(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KiB';
    return (bytes / 1048576).toFixed(1) + ' MiB';
  }
  input.addEventListener('change', function () {
    if (!selected) return;
    var files = input.files;
    if (!files || files.length === 0) { selected.textContent = ''; return; }
    var total = 0;
    for (var i = 0; i < files.length; i += 1) total += files[i].size;
    var folder = (files[0].webkitRelativePath || files[0].name).split('/')[0];
    selected.textContent = folder + ' · ' + files.length + (files.length === 1 ? ' file' : ' files') + ' · ' + human(total);
  });
  function fail(text) { status.textContent = text; submit.disabled = false; }

  function toBase64(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i += CHUNK) {
      out += btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
    }
    return out;
  }

  function readFile(file) {
    return file.arrayBuffer().then(function (buf) { return toBase64(new Uint8Array(buf)); });
  }

  function bundleFrom(list) {
    var first = (list[0].webkitRelativePath || list[0].name).split('/');
    var name = first.length > 1 ? first[0] : '';
    var entries = Array.prototype.map.call(list, function (file) {
      var rel = (file.webkitRelativePath || file.name).split('/').slice(1).join('/');
      return { file: file, path: rel };
    });
    return { name: name, entries: entries };
  }

  function showFindings(findings) {
    var list = document.createElement('ul');
    list.className = 'mt-1 list-disc pl-4 text-xs text-muted-foreground';
    findings.slice(0, 20).forEach(function (f) {
      var item = document.createElement('li');
      item.className = 'mt-1 break-all';
      item.textContent = String(f.ruleId) + ' [' + String(f.severity) + '] ' + String(f.file || '(skill)') + ':' + String(f.line) + ' — ' + String(f.excerpt).slice(0, 160);
      list.appendChild(item);
    });
    result.appendChild(list);
  }

  function showSuccess(data) {
    var summary = data.name + ' — ' + data.verdict + ', ' + data.state;
    line(summary, 'text-sm text-foreground break-all');
    if (data.reason) line(String(data.reason));
    if (data.message) line(String(data.message));
    if (data.refreshFailed) line('Files were written but this pod could not rescan; use Rescan.', 'text-xs text-warning break-words');
    line(data.state === 'pending_review' ? 'Held for review: it is not served until an operator approves it.' : 'Reload the page to see the catalog.');
  }

  submit.addEventListener('click', function () {
    clearResult();
    var list = input.files;
    if (!list || list.length === 0) { status.textContent = 'Choose a skill folder first.'; return; }
    if (maxFiles && list.length > maxFiles) { status.textContent = 'Too many files (limit ' + maxFiles + ').'; return; }
    var total = 0;
    for (var i = 0; i < list.length; i += 1) total += list[i].size;
    if (maxBytes && total > maxBytes) { status.textContent = 'Folder is too large (limit ' + maxBytes + ' bytes).'; return; }
    var bundle = bundleFrom(list);
    submit.disabled = true;
    status.textContent = 'Uploading…';
    Promise.all(bundle.entries.map(function (e) {
      return readFile(e.file).then(function (b64) { return { path: e.path, b64: b64 }; });
    })).then(function (files) {
      return fetch('/admin/skills/upload', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-splicedock-csrf': '1' },
        body: JSON.stringify({ name: bundle.name, replace: replace.checked, files: files })
      });
    }).then(function (response) {
      return response.json().catch(function () { return null; }).then(function (data) { return { ok: response.ok, status: response.status, data: data }; });
    }).then(function (r) {
      submit.disabled = false;
      if (r.ok && r.data && r.data.ok) { status.textContent = 'Uploaded.'; showSuccess(r.data); return; }
      var err = r.data && r.data.error ? r.data.error : null;
      status.textContent = 'Upload failed' + (err && err.code ? ' (' + String(err.code) + ')' : ' (HTTP ' + r.status + ')') + '.';
      if (err && err.message) line(String(err.message), 'text-xs text-warning break-words');
      if (err && Array.isArray(err.findings)) showFindings(err.findings);
    }).catch(function () { fail('Upload failed. Check the gateway logs and try again.'); });
  });
})();`;

export function renderUploadPanel(limits: SkillsUploadLimits): string {
  const body = `<p class="mb-3 text-xs text-muted-foreground">Pick a skill folder with a top-level SKILL.md; the folder name becomes the skill name. Limit: ${escapeHtml(String(limits.maxFiles))} files, ${escapeHtml(formatBytes(limits.maxTotalBytes))}. Dangerous bundles are refused. Suspicious ones are held for review, or blocked if <code>skills.scan.onSuspicious</code> is <code>reject</code>.</p>
<input id="skills-upload-files" type="file" webkitdirectory multiple data-max-files="${escapeHtml(String(limits.maxFiles))}" data-max-bytes="${escapeHtml(String(limits.maxTotalBytes))}" class="sr-only">
<label for="skills-upload-files" class="flex cursor-pointer flex-col items-center gap-1 border border-dashed border-border-strong p-5 text-center text-muted-foreground hover:bg-secondary">${icon('folderUp', 'size-6')}<span class="font-mono text-xs uppercase tracking-wider">Choose folder</span><span id="skills-upload-selected" class="break-all font-mono text-[11px] text-faint"></span></label>
<label class="mt-3 flex items-center gap-2 text-xs text-muted-foreground"><input id="skills-upload-replace" type="checkbox"> Replace existing</label>
<div class="mt-3 [&>button]:w-full">${btn('Upload', { variant: 'primary', attrs: 'id="skills-upload-submit"' })}</div>
<span id="skills-upload-status" role="status" class="mt-2 block text-xs text-muted-foreground"></span>
<div id="skills-upload-result" class="mt-2"></div>`;
  return panel({ title: 'Upload skill', cls: 'self-start lg:sticky lg:top-20', body });
}
