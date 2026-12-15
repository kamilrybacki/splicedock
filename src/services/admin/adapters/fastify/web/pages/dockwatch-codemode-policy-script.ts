// Client script for the Dockwatch → Code Mode judge policy editor.
// Plain ES5 string constant; never writes server or operator data with innerHTML.

export const CODEMODE_POLICY_SCRIPT = `(function () {
  var root = document.getElementById('codemode-policy-editor');
  if (!root) return;
  var msg = document.getElementById('cm-policy-msg');
  var errList = document.getElementById('cm-policy-errors');
  var saveBtn = document.getElementById('cm-policy-save');
  var resetBtn = document.getElementById('cm-policy-reset');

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
    if (msg) {
      msg.textContent = '';
      msg.className = 'text-sm text-destructive empty:hidden';
    }
    if (errList) {
      while (errList.firstChild) errList.removeChild(errList.firstChild);
    }
  }

  function say(text, isSuccess) {
    if (!msg) return;
    msg.className = isSuccess
      ? 'text-sm text-success empty:hidden'
      : 'text-sm text-destructive empty:hidden';
    msg.textContent = text;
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

  var addBtn = document.getElementById('cm-add-criterion');
  var tpl = document.getElementById('cm-criterion-tpl');
  var list = document.getElementById('cm-criteria-list');
  if (addBtn && tpl && list) {
    addBtn.addEventListener('click', function () {
      list.appendChild(tpl.content.cloneNode(true));
      var max = Number(list.getAttribute('data-max-criteria'));
      if (max > 0 && list.children.length > max) {
        say('Limit hint: at most ' + max + ' criteria are allowed (enforced on save).', false);
      }
    });
  }

  root.addEventListener('click', function (ev) {
    var node = ev.target;
    while (node && node !== root) {
      if (node.hasAttribute && node.hasAttribute('data-cm-mode-pill')) {
        var nextMode = node.getAttribute('data-cm-mode-pill') || '';
        var modeSel = document.getElementById('cm-mode');
        if (modeSel) {
          modeSel.value = nextMode;
          syncModePills(nextMode);
        }
        return;
      }
      if (node.hasAttribute && node.hasAttribute('data-remove-row')) {
        var row = node.closest ? node.closest('[data-cm-row]') : null;
        if (row && row.parentNode) row.parentNode.removeChild(row);
        return;
      }
      if (node.hasAttribute && node.hasAttribute('data-clear-field')) {
        var targetId = node.getAttribute('data-clear-field');
        var target = targetId ? document.getElementById(targetId) : null;
        if (target) target.value = '';
        return;
      }
      node = node.parentNode;
    }
  });

  function syncModePills(activeMode) {
    var pills = root.querySelectorAll('[data-cm-mode-pill]');
    for (var i = 0; i < pills.length; i += 1) {
      var p = pills[i];
      var m = p.getAttribute('data-cm-mode-pill') || '';
      if (m === activeMode) {
        p.className = m === 'enforce'
          ? 'bg-destructive px-2.5 py-1 font-mono text-[11px] font-bold uppercase text-destructive-foreground'
          : m === 'observe'
            ? 'bg-warning px-2.5 py-1 font-mono text-[11px] font-bold uppercase text-primary-foreground'
            : 'bg-secondary px-2.5 py-1 font-mono text-[11px] font-bold uppercase text-foreground';
      } else {
        p.className = 'px-2.5 py-1 font-mono text-[11px] uppercase text-muted-foreground hover:bg-secondary hover:text-foreground';
      }
    }
  }
  var modeSelect = document.getElementById('cm-mode');
  if (modeSelect) {
    modeSelect.addEventListener('change', function () { syncModePills(String(modeSelect.value || '')); });
  }

  function collectPolicy() {
    var policy = { version: 1 };
    var mode = val(root, '#cm-mode').trim();
    if (mode !== '') policy.mode = mode;
    var model = val(root, '#cm-model').trim();
    if (model !== '') policy.model = model;
    var scriptPrompt = val(root, '#cm-script-prompt').trim();
    if (scriptPrompt !== '') policy.scriptPrompt = scriptPrompt;
    var tracePrompt = val(root, '#cm-trace-prompt').trim();
    if (tracePrompt !== '') policy.tracePrompt = tracePrompt;

    var timeoutStr = val(root, '#cm-timeout-ms').trim();
    if (timeoutStr !== '') policy.timeoutMs = Number(timeoutStr);
    var maxCharsStr = val(root, '#cm-max-script-chars').trim();
    if (maxCharsStr !== '') policy.maxScriptChars = Number(maxCharsStr);
    var maxCallsStr = val(root, '#cm-max-static-calls').trim();
    if (maxCallsStr !== '') policy.maxStaticCalls = Number(maxCallsStr);

    var criteria = [];
    var rows = root.querySelectorAll('#cm-criteria-list [data-cm-criterion-row]');
    for (var i = 0; i < rows.length; i += 1) {
      var r = rows[i];
      criteria.push({
        id: val(r, '[data-criterion-field="id"]').trim(),
        name: val(r, '[data-criterion-field="name"]').trim(),
        prompt: val(r, '[data-criterion-field="prompt"]').trim(),
        severity: val(r, '[data-criterion-field="severity"]'),
        enabled: checked(r, '[data-criterion-field="enabled"]')
      });
    }
    if (criteria.length > 0) policy.criteria = criteria;

    return policy;
  }

  function putPolicy(payload, successText, failVerb) {
    clearStatus();
    setBusy(true);
    fetch('/admin/dockwatch/codemode-policy', {
      method: 'PUT',
      credentials: 'same-origin',
      redirect: 'manual',
      headers: { 'content-type': 'application/json', 'x-splicedock-csrf': '1' },
      body: JSON.stringify(payload)
    }).then(function (r) {
      if (r.type === 'opaqueredirect') {
        say('Session expired. Reload the page and sign in again.', false);
        setBusy(false);
        return;
      }
      if (r.status === 422) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          var details = j && j.error && Array.isArray(j.error.details) ? j.error.details : [];
          if (details.length > 0) {
            say('Could not ' + failVerb + ' the policy — fix the issues below.', false);
            showDetails(details);
          } else {
            say(j && j.error && j.error.message ? String(j.error.message) : 'The policy was refused.', false);
          }
          setBusy(false);
        });
      }
      if (!r.ok) {
        say('Could not ' + failVerb + ' the policy (HTTP ' + r.status + ').', false);
        setBusy(false);
        return;
      }
      say(successText, true);
      window.location.reload();
    }).catch(function () {
      say('Could not reach the gateway.', false);
      setBusy(false);
    });
  }

  if (saveBtn) {
    saveBtn.addEventListener('click', function () {
      putPolicy(collectPolicy(), 'Policy saved. Reloading…', 'save');
    });
  }

  if (resetBtn) {
    resetBtn.addEventListener('click', function () {
      if (!window.confirm('Restore Code Mode judge settings to defaults? Every field will revert to inheriting defaults/environment values.')) return;
      putPolicy({}, 'Defaults restored. Reloading…', 'restore');
    });
  }
})();`;
