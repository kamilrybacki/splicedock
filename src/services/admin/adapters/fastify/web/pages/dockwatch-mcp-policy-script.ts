// Client script for the Dockwatch → MCP guard rules policy editor.
// Plain ES5 string constant; never writes server or operator data with innerHTML.

export const MCP_POLICY_SCRIPT = `(function () {
  var root = document.getElementById('mcp-policy-editor');
  if (!root) return;
  var msg = document.getElementById('mcp-policy-msg');
  var errList = document.getElementById('mcp-policy-errors');
  var saveBtn = document.getElementById('mcp-policy-save');
  var resetBtn = document.getElementById('mcp-policy-reset');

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

  function bindAdd(btnId, tplId, listId, maxAttr, label) {
    var btn = document.getElementById(btnId);
    var tpl = document.getElementById(tplId);
    var list = document.getElementById(listId);
    if (!btn || !tpl || !list) return;
    btn.addEventListener('click', function () {
      list.appendChild(tpl.content.cloneNode(true));
      if (maxAttr) {
        var max = Number(list.getAttribute(maxAttr));
        if (max > 0 && list.children.length > max) {
          say('Limit hint: at most ' + max + ' ' + label + ' are allowed (enforced on save).', false);
        }
      }
    });
  }

  bindAdd('mcp-add-custom', 'mcp-custom-tpl', 'mcp-custom-list', 'data-max-rules', 'custom rules');
  bindAdd('mcp-add-weight', 'mcp-weight-tpl', 'mcp-weights-list', 'data-max-entries', 'scoring entries');
  bindAdd('mcp-add-cap', 'mcp-cap-tpl', 'mcp-caps-list', 'data-max-entries', 'scoring entries');
  bindAdd('mcp-add-criterion', 'mcp-criterion-tpl', 'mcp-criteria-list', 'data-max-criteria', 'criteria');

  root.addEventListener('click', function (ev) {
    var node = ev.target;
    while (node && node !== root) {
      if (node.hasAttribute && node.hasAttribute('data-remove-row')) {
        var row = node.closest ? node.closest('[data-mcp-row]') : null;
        if (row && row.parentNode) row.parentNode.removeChild(row);
        return;
      }
      node = node.parentNode;
    }
  });

  root.addEventListener('change', function (ev) {
    var t = ev.target;
    if (!t || !t.getAttribute) return;
    if (t.getAttribute('data-custom-field') === 'effect') {
      var row = t.closest ? t.closest('[data-mcp-custom-row]') : null;
      var w = row ? row.querySelector('[data-custom-field="weight"]') : null;
      if (w) w.disabled = t.value !== 'weight';
    }
  });

  function collectBuiltins() {
    var out = {};
    var hasAny = false;
    var rows = root.querySelectorAll('[data-mcp-builtin-row]');
    for (var i = 0; i < rows.length; i += 1) {
      var cb = rows[i].querySelector('[data-mcp-builtin-enabled]');
      var sel = rows[i].querySelector('[data-mcp-builtin-severity]');
      var wt = rows[i].querySelector('[data-mcp-builtin-weight]');
      if (!cb || !sel || !wt) continue;
      var id = cb.getAttribute('data-mcp-builtin-enabled');
      var shippedEnabled = cb.getAttribute('data-shipped') === '1';
      var shippedSeverity = sel.getAttribute('data-shipped');
      var shippedWeight = Number(wt.getAttribute('data-shipped'));
      var entry = {};
      var changed = false;
      if (cb.checked !== shippedEnabled) {
        entry.enabled = cb.checked;
        changed = true;
      }
      if (sel.value && sel.value !== shippedSeverity) {
        entry.severity = sel.value;
        changed = true;
      }
      var wtStr = String(wt.value).trim();
      if (wtStr !== '' && Number(wtStr) !== shippedWeight) {
        entry.weight = Number(wtStr);
        changed = true;
      }
      if (changed && id) {
        out[id] = entry;
        hasAny = true;
      }
    }
    var prows = root.querySelectorAll('[data-mcp-pattern-row]');
    for (var j = 0; j < prows.length; j += 1) {
      var pcb = prows[j].querySelector('[data-mcp-pattern-enabled]');
      if (!pcb) continue;
      var pid = pcb.getAttribute('data-mcp-pattern-enabled');
      var pShipped = pcb.getAttribute('data-shipped') === '1';
      if (pid && pcb.checked !== pShipped) {
        out[pid] = { enabled: pcb.checked };
        hasAny = true;
      }
    }
    return hasAny ? out : undefined;
  }

  function collectCustom() {
    var out = [];
    var rows = root.querySelectorAll('#mcp-custom-list [data-mcp-custom-row]');
    for (var i = 0; i < rows.length; i += 1) {
      var r = rows[i];
      var eff = val(r, '[data-custom-field="effect"]');
      var item = {
        id: val(r, '[data-custom-field="id"]').trim(),
        description: val(r, '[data-custom-field="description"]').trim(),
        pattern: val(r, '[data-custom-field="pattern"]'),
        flags: val(r, '[data-custom-field="flags"]').trim(),
        scope: val(r, '[data-custom-field="scope"]'),
        category: val(r, '[data-custom-field="category"]').trim(),
        effect: eff,
        enabled: checked(r, '[data-custom-field="enabled"]')
      };
      if (eff === 'weight') {
        var wtStr = val(r, '[data-custom-field="weight"]').trim();
        if (wtStr !== '') item.weight = Number(wtStr);
      }
      out.push(item);
    }
    return out;
  }

  function collectKvMap(listSelector) {
    var map = {};
    var count = 0;
    var rows = root.querySelectorAll(listSelector + ' [data-mcp-kv-row]');
    for (var i = 0; i < rows.length; i += 1) {
      var k = val(rows[i], '[data-kv-field="key"]').trim();
      var v = val(rows[i], '[data-kv-field="value"]').trim();
      if (k === '' && v === '') continue;
      map[k] = v === '' ? NaN : Number(v);
      count += 1;
    }
    return count > 0 ? map : undefined;
  }

  function collectScoring() {
    var scoring = {};
    var hasAny = false;
    var thStr = val(root, '#mcp-review-threshold').trim();
    if (thStr !== '') {
      scoring.reviewThreshold = Number(thStr);
      hasAny = true;
    }
    var weights = collectKvMap('#mcp-weights-list');
    if (weights) {
      scoring.weights = weights;
      hasAny = true;
    }
    var caps = collectKvMap('#mcp-caps-list');
    if (caps) {
      scoring.categoryCaps = caps;
      hasAny = true;
    }
    return hasAny ? scoring : undefined;
  }

  function collectJudge() {
    var enabled = checked(root, '#mcp-judge-enabled');
    var required = checked(root, '#mcp-judge-required');
    var maxCharsStr = val(root, '#mcp-judge-max-chars').trim();
    var cacheTtlStr = val(root, '#mcp-judge-cache-ttl-ms').trim();
    var criteria = [];
    var rows = root.querySelectorAll('#mcp-criteria-list [data-mcp-criterion-row]');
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
    if (!enabled && !required && criteria.length === 0 && maxCharsStr === '' && cacheTtlStr === '') {
      return undefined;
    }
    var judge = {
      enabled: enabled,
      required: required,
      criteria: criteria
    };
    if (maxCharsStr !== '') judge.maxChars = Number(maxCharsStr);
    if (cacheTtlStr !== '') judge.cacheTtlMs = Number(cacheTtlStr);
    return judge;
  }

  function collectPolicy() {
    var policy = { version: 1 };
    var builtins = collectBuiltins();
    if (builtins) policy.builtins = builtins;
    var custom = collectCustom();
    if (custom.length > 0) policy.custom = custom;
    var scoring = collectScoring();
    if (scoring) policy.scoring = scoring;
    var judge = collectJudge();
    if (judge) policy.judge = judge;
    return policy;
  }

  function putPolicy(payload, successText, failVerb) {
    clearStatus();
    setBusy(true);
    fetch('/admin/dockwatch/mcp-policy', {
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
      if (!window.confirm('Restore MCP guard rules to shipped defaults? This clears built-in overrides, custom rules, scoring overrides and manifest judge settings.')) return;
      putPolicy({}, 'Defaults restored. Reloading…', 'restore');
    });
  }

  // Live MCP Guard Payload Simulator (DOM-only, zero markup injection)
  var simInput = document.getElementById('mcp-sim-input');
  var simVerdict = document.getElementById('mcp-sim-verdict');
  var simMatches = document.getElementById('mcp-sim-matches');
  function runSim() {
    if (!simInput || !simMatches || !simVerdict) return;
    while (simMatches.firstChild) simMatches.removeChild(simMatches.firstChild);
    var text = String(simInput.value || '');
    var hits = [];
    var hasReview = false;
    var weightSum = 0;
    if (text.trim()) {
      var patRows = root.querySelectorAll('[data-mcp-pattern-row]');
      for (var i = 0; i < patRows.length; i += 1) {
        var pr = patRows[i];
        var chk = pr.querySelector('[data-mcp-pattern-enabled]');
        if (!chk || !chk.checked) continue;
        var psrc = pr.getAttribute('data-mcp-pattern-src') || '';
        var pflags = pr.getAttribute('data-mcp-pattern-flags') || 'i';
        var pid = pr.getAttribute('data-mcp-pattern-row') || 'builtin';
        if (!psrc) continue;
        try {
          var re = new RegExp(psrc, pflags);
          var m = re.exec(text);
          if (m) {
            hasReview = true;
            hits.push('BUNDLED · ' + pid + ' matched "' + m[0] + '"');
          }
        } catch (e) {}
      }
      var customRows = root.querySelectorAll('#mcp-custom-list [data-mcp-custom-row]');
      for (var c = 0; c < customRows.length; c += 1) {
        var cr = customRows[c];
        if (!checked(cr, '[data-custom-field="enabled"]')) continue;
        var cpat = val(cr, '[data-custom-field="pattern"]');
        var cflags = val(cr, '[data-custom-field="flags"]') || 'i';
        var cid = val(cr, '[data-custom-field="id"]') || 'custom-rule';
        var ceff = val(cr, '[data-custom-field="effect"]') || 'review';
        var cwt = Number(val(cr, '[data-custom-field="weight"]') || 0);
        if (!cpat) continue;
        try {
          var cre = new RegExp(cpat, cflags);
          var cm = cre.exec(text);
          if (cm) {
            if (ceff === 'review') hasReview = true;
            else weightSum += cwt;
            hits.push('CUSTOM · ' + cid + ' (' + ceff + ') matched "' + cm[0] + '"');
          }
        } catch (e) {}
      }
    }
    if (hasReview) {
      simVerdict.className = 'inline-flex items-center border border-warning/70 px-1.5 py-px font-mono text-[11px] uppercase text-warning';
      simVerdict.textContent = 'verdict: review';
    } else if (weightSum > 0) {
      simVerdict.className = 'inline-flex items-center border border-info/70 px-1.5 py-px font-mono text-[11px] uppercase text-info';
      simVerdict.textContent = 'verdict: weight +' + String(weightSum);
    } else {
      simVerdict.className = 'inline-flex items-center border border-success/60 px-1.5 py-px font-mono text-[11px] uppercase text-success';
      simVerdict.textContent = 'verdict: allow';
    }
    if (hits.length === 0) {
      var emptyLi = document.createElement('li');
      emptyLi.textContent = text.trim() ? 'No enabled MCP Guard rules matched this payload.' : 'Enter a payload or pick a sample above to simulate.';
      simMatches.appendChild(emptyLi);
    } else {
      for (var h = 0; h < hits.length; h += 1) {
        var li = document.createElement('li');
        li.className = 'border border-border bg-background px-2.5 py-1.5 text-foreground';
        li.textContent = hits[h];
        simMatches.appendChild(li);
      }
    }
  }
  if (simInput) {
    simInput.addEventListener('input', runSim);
    root.addEventListener('change', runSim);
    runSim();
  }
  root.querySelectorAll('[data-mcp-sim-sample]').forEach(function (el) {
    el.addEventListener('click', function () {
      if (!simInput) return;
      simInput.value = el.getAttribute('data-mcp-sim-sample') || '';
      runSim();
    });
  });
})();`;
