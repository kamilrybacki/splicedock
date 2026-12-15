// Client script for the Dockwatch → Skill scanning policy editor.
// Plain ES5 string constant; never writes server or operator data with innerHTML.

export const SKILL_SCAN_SCRIPT = `(function () {
  var root = document.getElementById('skill-scan-editor');
  if (!root) return;
  var msg = document.getElementById('scan-policy-msg');
  var errList = document.getElementById('scan-policy-errors');
  var saveBtn = document.getElementById('scan-policy-save');
  var resetBtn = document.getElementById('scan-policy-reset');

  // The page auto-refreshes every 60 s; stop that as soon as the operator starts editing
  // so unsaved changes are never discarded.
  function stopAutoRefresh() {
    var m = document.querySelector('meta[http-equiv="refresh"]');
    if (m && m.parentNode) m.parentNode.removeChild(m);
  }
  root.addEventListener('input', stopAutoRefresh);
  root.addEventListener('change', stopAutoRefresh);
  root.addEventListener('click', function (ev) {
    var t = ev.target;
    if (t && t.closest && t.closest('button')) stopAutoRefresh();
  });

  function clearStatus() {
    if (msg) msg.textContent = '';
    if (errList) {
      while (errList.firstChild) errList.removeChild(errList.firstChild);
    }
  }

  function say(text) {
    if (msg) msg.textContent = text;
  }

  function showDetails(items) {
    if (!errList) return;
    while (errList.firstChild) errList.removeChild(errList.firstChild);
    for (var i = 0; i < items.length; i += 1) {
      var li = document.createElement('li');
      li.textContent = String(items[i]);
      errList.appendChild(li);
    }
  }

  function setBusy(busy) {
    if (saveBtn) saveBtn.disabled = busy;
    if (resetBtn) resetBtn.disabled = busy;
  }

  function val(parent, selector) {
    var el = parent.querySelector(selector);
    return el ? String(el.value) : '';
  }

  function checked(parent, selector) {
    var el = parent.querySelector(selector);
    return Boolean(el && el.checked);
  }

  function bindAdd(btnId, tplId, listId) {
    var btn = document.getElementById(btnId);
    var tpl = document.getElementById(tplId);
    var list = document.getElementById(listId);
    if (!btn || !tpl || !list) return;
    btn.addEventListener('click', function () {
      list.appendChild(tpl.content.cloneNode(true));
    });
  }

  bindAdd('scan-add-custom', 'scan-custom-tpl', 'scan-custom-list');
  bindAdd('scan-add-criterion', 'scan-criterion-tpl', 'scan-criteria-list');
  bindAdd('scan-add-exemption', 'scan-exemption-tpl', 'scan-exemptions-list');

  root.addEventListener('click', function (ev) {
    var node = ev.target;
    while (node && node !== root) {
      if (node.hasAttribute && node.hasAttribute('data-remove-row')) {
        var row = node.closest ? node.closest('[data-scan-row]') : null;
        if (row && row.parentNode) row.parentNode.removeChild(row);
        return;
      }
      node = node.parentNode;
    }
  });

  function collectBuiltins() {
    var out = {};
    var rows = root.querySelectorAll('[data-builtin-row]');
    for (var i = 0; i < rows.length; i += 1) {
      var cb = rows[i].querySelector('[data-builtin-enabled]');
      var sel = rows[i].querySelector('[data-builtin-severity]');
      if (!cb || !sel) continue;
      var id = cb.getAttribute('data-builtin-enabled');
      var shipped = sel.getAttribute('data-shipped');
      var entry = {};
      var changed = false;
      if (!cb.checked) {
        entry.enabled = false;
        changed = true;
      }
      if (sel.value && sel.value !== shipped) {
        entry.severity = sel.value;
        changed = true;
      }
      if (changed && id) out[id] = entry;
    }
    return out;
  }

  function collectCustom() {
    var out = [];
    var rows = root.querySelectorAll('#scan-custom-list [data-custom-row]');
    for (var i = 0; i < rows.length; i += 1) {
      var r = rows[i];
      var item = {
        id: val(r, '[data-custom-field="id"]').trim(),
        description: val(r, '[data-custom-field="description"]').trim(),
        pattern: val(r, '[data-custom-field="pattern"]'),
        flags: val(r, '[data-custom-field="flags"]').trim(),
        severity: val(r, '[data-custom-field="severity"]'),
        enabled: checked(r, '[data-custom-field="enabled"]')
      };
      var req = val(r, '[data-custom-field="requires"]');
      if (req.trim() !== '') item.requires = req;
      out.push(item);
    }
    return out;
  }

  function collectJudge() {
    var judge = {
      enabled: checked(root, '#scan-judge-enabled'),
      criteria: []
    };
    var baseUrl = val(root, '#scan-judge-base-url').trim();
    if (baseUrl !== '') judge.baseUrl = baseUrl;
    var model = val(root, '#scan-judge-model').trim();
    if (model !== '') judge.model = model;
    var timeoutStr = val(root, '#scan-judge-timeout-ms').trim();
    if (timeoutStr !== '') judge.timeoutMs = Number(timeoutStr);
    var maxCharsStr = val(root, '#scan-judge-max-chars').trim();
    if (maxCharsStr !== '') judge.maxChars = Number(maxCharsStr);

    var rows = root.querySelectorAll('#scan-criteria-list [data-criterion-row]');
    for (var i = 0; i < rows.length; i += 1) {
      var r = rows[i];
      judge.criteria.push({
        id: val(r, '[data-criterion-field="id"]').trim(),
        name: val(r, '[data-criterion-field="name"]').trim(),
        prompt: val(r, '[data-criterion-field="prompt"]').trim(),
        severity: val(r, '[data-criterion-field="severity"]'),
        enabled: checked(r, '[data-criterion-field="enabled"]')
      });
    }
    return judge;
  }

  function collectExemptions() {
    var out = [];
    var rows = root.querySelectorAll('#scan-exemptions-list [data-exemption-row]');
    for (var i = 0; i < rows.length; i += 1) {
      var r = rows[i];
      out.push({
        path: val(r, '[data-exemption-field="path"]').trim(),
        note: val(r, '[data-exemption-field="note"]').trim()
      });
    }
    return out;
  }

  function collectPolicy() {
    var version = Number(root.getAttribute('data-policy-version')) || 1;
    return {
      version: version,
      builtins: collectBuiltins(),
      custom: collectCustom(),
      judge: collectJudge(),
      exemptions: collectExemptions()
    };
  }

  if (saveBtn) {
    saveBtn.addEventListener('click', function () {
      clearStatus();
      setBusy(true);
      fetch('/admin/dockwatch/scan-policy', {
        method: 'PUT',
        credentials: 'same-origin',
        redirect: 'manual',
        headers: { 'content-type': 'application/json', 'x-splicedock-csrf': '1' },
        body: JSON.stringify(collectPolicy())
      }).then(function (r) {
        if (r.type === 'opaqueredirect') {
          say('Session expired. Reload the page and sign in again.');
          setBusy(false);
          return;
        }
        if (r.status === 422) {
          return r.json().catch(function () { return {}; }).then(function (j) {
            var details = j && j.error && Array.isArray(j.error.details) ? j.error.details : [];
            if (details.length > 0) {
              say('Could not save the policy — fix the issues below.');
              showDetails(details);
            } else {
              say('The policy was refused.');
            }
            setBusy(false);
          });
        }
        if (!r.ok) {
          say('Could not save the policy (HTTP ' + r.status + ').');
          setBusy(false);
          return;
        }
        window.location.reload();
      }).catch(function () {
        say('Could not reach the gateway.');
        setBusy(false);
      });
    });
  }

  if (resetBtn) {
    resetBtn.addEventListener('click', function () {
      if (!window.confirm('Reset the skill-scan policy to shipped defaults? This removes custom rules, judge criteria and exemptions.')) return;
      clearStatus();
      setBusy(true);
      fetch('/admin/dockwatch/scan-policy/reset', {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'manual',
        headers: { 'x-splicedock-csrf': '1' }
      }).then(function (r) {
        if (r.type === 'opaqueredirect') {
          say('Session expired. Reload the page and sign in again.');
          setBusy(false);
          return;
        }
        if (!r.ok) {
          say('Could not reset the policy (HTTP ' + r.status + ').');
          setBusy(false);
          return;
        }
        window.location.reload();
      }).catch(function () {
        say('Could not reach the gateway.');
        setBusy(false);
      });
    });
  }
})();`;
