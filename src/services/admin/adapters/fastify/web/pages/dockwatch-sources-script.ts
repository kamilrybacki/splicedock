// Client script for the Custom sources panel. It talks to /admin/dockwatch/sources,
// builds no markup from data (textContent only), and stops the page auto-refresh while
// a definition is being edited so a reload cannot swallow it.
export const DOCKWATCH_SOURCES_SCRIPT = `(function () {
  var editor = document.getElementById('dockwatch-source-editor');
  if (!editor) return;
  var msg = document.getElementById('dockwatch-source-msg');
  var errList = document.getElementById('dockwatch-source-errors');
  var out = document.getElementById('dockwatch-source-test-output');

  function say(text, ok) {
    if (!msg) return;
    msg.className = ok ? 'text-sm text-success empty:hidden' : 'text-sm text-destructive empty:hidden';
    msg.textContent = text;
  }
  function clearOut() {
    if (errList) { while (errList.firstChild) errList.removeChild(errList.firstChild); }
    if (out) { while (out.firstChild) out.removeChild(out.firstChild); }
  }
  function showErrors(items) {
    if (!errList) return;
    for (var i = 0; i < items.length; i += 1) {
      var li = document.createElement('li');
      li.textContent = String(items[i]);
      errList.appendChild(li);
    }
  }
  function listInto(parent, values) {
    var ul = document.createElement('ul');
    ul.className = 'list-disc pl-5';
    for (var i = 0; i < values.length; i += 1) {
      var li = document.createElement('li');
      li.textContent = values[i];
      ul.appendChild(li);
    }
    parent.appendChild(ul);
  }
  function parse() {
    try { return { ok: true, value: JSON.parse(String(editor.value)) }; }
    catch (e) { return { ok: false }; }
  }
  function send(url, method, payload) {
    return fetch(url, {
      method: method,
      credentials: 'same-origin',
      redirect: 'manual',
      headers: { 'content-type': 'application/json', 'x-splicedock-csrf': '1' },
      body: payload === undefined ? undefined : JSON.stringify(payload)
    });
  }
  function handle(r, onJson) {
    if (r.type === 'opaqueredirect') { say('Session expired. Reload the page and sign in again.', false); return; }
    return r.json().catch(function () { return {}; }).then(function (j) { onJson(r, j); });
  }
  function unreachable() { say('Could not reach the gateway.', false); }

  editor.addEventListener('input', function () {
    var refresh = document.querySelector('meta[http-equiv="refresh"]');
    if (refresh && refresh.parentNode) refresh.parentNode.removeChild(refresh);
  });

  var validateBtn = document.getElementById('dockwatch-source-validate');
  if (validateBtn) validateBtn.addEventListener('click', function () {
    clearOut();
    var p = parse();
    if (!p.ok) { say('Definition is not valid JSON.', false); return; }
    send('/admin/dockwatch/sources/test', 'POST', p.value).then(function (r) {
      return handle(r, function (res, j) {
        if (j && j.ok === true) { say('Valid — ' + String(j.indicators) + ' indicators.', true); }
        else if (j && j.ok === false) { showErrors([String(j.error)]); say('The definition is not valid.', false); }
        else { say('Could not validate (HTTP ' + res.status + ').', false); }
      });
    }).catch(unreachable);
  });

  var testBtn = document.getElementById('dockwatch-source-test');
  if (testBtn) testBtn.addEventListener('click', function () {
    clearOut();
    var p = parse();
    if (!p.ok) { say('Definition is not valid JSON.', false); return; }
    send('/admin/dockwatch/sources/test', 'POST', p.value).then(function (r) {
      return handle(r, function (res, j) {
        if (!j || j.ok !== true) { showErrors([String(j && j.error)]); say('The definition is not valid.', false); return; }
        say('Test OK — ' + String(j.indicators) + ' indicators.', true);
        if (!out) return;
        var labels = j.labels || {};
        var keys = Object.keys(labels).sort();
        var lines = [];
        for (var i = 0; i < keys.length; i += 1) lines.push(keys[i] + ': ' + String(labels[keys[i]]));
        if (lines.length > 0) listInto(out, lines);
        var sample = Array.isArray(j.sample) ? j.sample : [];
        if (sample.length > 0) {
          var head = document.createElement('p');
          head.className = 'mt-2 font-mono text-[11px] uppercase text-faint';
          head.textContent = 'Sample (labels only)';
          out.appendChild(head);
          var shown = [];
          for (var k = 0; k < sample.length; k += 1) {
            var it = sample[k] || {};
            shown.push(String(it.kind) + ' · ' + String(it.label));
          }
          listInto(out, shown);
        }
      });
    }).catch(unreachable);
  });

  var saveBtn = document.getElementById('dockwatch-source-save');
  if (saveBtn) saveBtn.addEventListener('click', function () {
    clearOut();
    var p = parse();
    if (!p.ok) { say('Definition is not valid JSON.', false); return; }
    send('/admin/dockwatch/sources', 'POST', p.value).then(function (r) {
      return handle(r, function (res, j) {
        if (res.status === 422) {
          var details = j && j.error && Array.isArray(j.error.details) ? j.error.details : [];
          showErrors(details);
          say('The definition was refused — fix the issues below.', false);
          return;
        }
        if (!res.ok || !j || j.ok !== true) { say('Could not save the definition (HTTP ' + res.status + ').', false); return; }
        say('Saved version ' + String(j.version) + '. Reloading…', true);
        window.location.reload();
      });
    }).catch(unreachable);
  });

  function loadSource(id) {
    say('Loading ' + id + '…', true);
    fetch('/admin/dockwatch/sources/' + encodeURIComponent(id), { credentials: 'same-origin', redirect: 'manual' })
      .then(function (r) {
        if (r.type === 'opaqueredirect') { say('Session expired. Reload the page and sign in again.', false); return; }
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok || !j || typeof j !== 'object') { say('Could not load the source (HTTP ' + r.status + ').', false); return; }
          editor.value = JSON.stringify(j.definition, null, 2);
          var active = j.activeVersion === null ? 'none' : String(j.activeVersion);
          say('Loaded ' + String(j.id) + ' (active version ' + active + ').', true);
        });
      }).catch(unreachable);
  }

  var edits = document.querySelectorAll('[data-source-edit]');
  for (var e = 0; e < edits.length; e += 1) {
    (function (el) {
      el.addEventListener('click', function () { var id = el.getAttribute('data-source-edit'); if (id) loadSource(id); });
    })(edits[e]);
  }

  function act(url, button) {
    button.disabled = true;
    send(url, 'POST').then(function (r) {
      return handle(r, function (res) {
        if (!res.ok) { say('The change was refused (HTTP ' + res.status + ').', false); button.disabled = false; return; }
        window.location.reload();
      });
    }).catch(function () { button.disabled = false; unreachable(); });
  }

  var acts = document.querySelectorAll('[data-source-activate]');
  for (var a = 0; a < acts.length; a += 1) {
    (function (el) {
      el.addEventListener('click', function () {
        var id = el.getAttribute('data-source-activate');
        var version = Number(el.getAttribute('data-latest-version'));
        if (!id || !version) return;
        el.disabled = true;
        send('/admin/dockwatch/sources/' + encodeURIComponent(id) + '/activate', 'POST', { version: version }).then(function (r) {
          return handle(r, function (res) {
            if (!res.ok) { say('Could not activate (HTTP ' + res.status + ').', false); el.disabled = false; return; }
            window.location.reload();
          });
        }).catch(function () { el.disabled = false; unreachable(); });
      });
    })(acts[a]);
  }

  var deacts = document.querySelectorAll('[data-source-deactivate]');
  for (var d = 0; d < deacts.length; d += 1) {
    (function (el) {
      el.addEventListener('click', function () {
        var id = el.getAttribute('data-source-deactivate');
        if (id) act('/admin/dockwatch/sources/' + encodeURIComponent(id) + '/deactivate', el);
      });
    })(deacts[d]);
  }

  var modes = document.querySelectorAll('[data-source-mode]');
  for (var m = 0; m < modes.length; m += 1) {
    (function (el) {
      el.addEventListener('change', function () {
        var id = el.getAttribute('data-source-mode');
        var next = String(el.value);
        var prev = el.getAttribute('data-mode') || 'audit';
        if (!id) return;
        if ((next === 'review' || next === 'block') && !window.confirm('Promote ' + id + ' to ' + next + '? Findings will be enforced.')) {
          el.value = prev;
          return;
        }
        el.disabled = true;
        send('/admin/dockwatch/sources/' + encodeURIComponent(id) + '/mode', 'PUT', { mode: next, confirm: next !== 'audit' }).then(function (r) {
          return handle(r, function (res) {
            if (!res.ok) { say('Could not change the mode (HTTP ' + res.status + ').', false); el.value = prev; el.disabled = false; return; }
            window.location.reload();
          });
        }).catch(function () { el.value = prev; el.disabled = false; unreachable(); });
      });
    })(modes[m]);
  }
})();`;
