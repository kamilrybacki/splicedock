// Client script for Sources & Wizard (ADR 0018).
// Protocol categories: Static Datasets, API, Feeds.
// Supports both process(row) -> OSINT indicators[] and classify(record) -> label.
// Builds DOM strictly with createElement + textContent and stops auto-refresh on edit.
export const DOCKWATCH_SOURCES_SCRIPT = `(function () {
  var editor = document.getElementById('dockwatch-source-editor');
  if (!editor) return;
  var msg = document.getElementById('dockwatch-source-msg');
  var defaultMsg = document.getElementById('dw-sources-table-msg');
  var tableMsg = defaultMsg;
  var errList = document.getElementById('dockwatch-source-errors');
  var out = document.getElementById('dockwatch-source-test-output');
  var editBanner = document.getElementById('dw-wiz-editing-banner');
  var editLabel = document.getElementById('dw-wiz-editing-label');
  var openStep1Btn = document.getElementById('dw-wiz-open-step1');
  var resetNewBtn = document.getElementById('dw-wiz-reset-new');
  var wizRoot = document.getElementById('dw-source-wizard');

  var wizId = document.getElementById('dw-wiz-id');
  var wizTitle = document.getElementById('dw-wiz-title');
  var wizUrl = document.getElementById('dw-wiz-url');
  var wizSsrf = document.getElementById('dw-wiz-ssrf-status');
  var wizSecretRef = document.getElementById('dw-wiz-secret-ref');
  var wizSecretHdr = document.getElementById('dw-wiz-secret-header');
  var wizInterval = document.getElementById('dw-wiz-interval');
  var wizMaxAge = document.getElementById('dw-wiz-maxage');
  var wizParser = document.getElementById('dw-wiz-parser');
  var wizPathWrap = document.getElementById('dw-wiz-path-wrap');
  var wizPath = document.getElementById('dw-wiz-path');
  var wizKind = document.getElementById('dw-wiz-kind');
  var wizValue = document.getElementById('dw-wiz-value');
  var wizTransform = document.getElementById('dw-wiz-transform');
  var wizSample = document.getElementById('dw-wiz-sample');
  var wizPreviewBody = document.getElementById('dw-wiz-preview-body');
  var wizPreviewCount = document.getElementById('dw-wiz-preview-count');
  var wizProcMode = document.getElementById('dw-wiz-proc-mode');
  var wizDefaultLabel = document.getElementById('dw-wiz-default-label');
  var wizClassify = document.getElementById('dw-wiz-classify');
  var wizClassifyOut = document.getElementById('dw-wiz-classify-out');
  var wizClassifySummary = document.getElementById('dw-wiz-classify-summary');
  var wizYaml = document.getElementById('dw-wiz-yaml');
  var wizPrev = document.getElementById('dw-wiz-prev');
  var wizNext = document.getElementById('dw-wiz-next');
  var wizStepLabel = document.getElementById('dw-wiz-step-indicator');

  var currentCategory = 'static-dataset';
  var preservedSignature = undefined;
  var preservedExternalId = undefined;
  var preservedAttributes = undefined;

  var SAMPLES_BY_FORMAT = {
    text: '# Static HTTPS dataset (1 host per line)\\nphish-login.bad.example\\nmalicious-cdn.evil.example\\ndropper.darknet.example',
    csv: 'host,confidence,category\\nc2-beacon.darknet.example,99,c2\\nscanner-44.botnet.example,82,scan\\nbenign-node.test.example,10,clean',
    json: JSON.stringify({
      items: [
        { id: 'IOC-1', domain: 'c2-node.bad-actor.example', status: 'active', severity: 'high' },
        { id: 'IOC-2', domain: 'relay.grey-net.example', status: 'active', severity: 'medium' },
        { id: 'IOC-3', domain: 'retired.old.example', status: 'inactive', severity: 'high' }
      ]
    }, null, 2),
    jsonl: '{"id":"ADV-1","ecosystem":"npm","name":"stealer-mcp","verdict":"known_bad"}\\n{"id":"ADV-2","ecosystem":"pypi","name":"typo-client","verdict":"suspect"}\\n{"id":"ADV-3","ecosystem":"npm","name":"retracted-pkg","withdrawn":true}'
  };

  function isDefaultSample(txt) {
    var t = String(txt || '').trim();
    if (!t) return true;
    var keys = Object.keys(SAMPLES_BY_FORMAT);
    for (var i = 0; i < keys.length; i += 1) {
      if (SAMPLES_BY_FORMAT[keys[i]].trim() === t) return true;
    }
    return false;
  }

  function sampleForFormat(fmt) {
    return SAMPLES_BY_FORMAT[fmt] || SAMPLES_BY_FORMAT.text;
  }

  var PRESETS = {
    'static-dataset': {
      def: {
        apiVersion: 'dockwatch.splicedock/v1',
        id: 'static-domain-dataset',
        title: 'Static Domain Blocklist Dataset',
        category: 'static-dataset',
        fetch: {
          url: 'https://example.org/datasets/malicious-domains.txt',
          secretHeader: 'Authorization',
          intervalMs: 3600000,
          maxAgeMs: 86400000,
          timeoutMs: 15000,
          maxBytes: 16777216
        },
        parser: { type: 'text' },
        mapping: { kind: 'host', value: '$', transform: 'lowercase' },
        defaultLabel: 'malicious'
      },
      sample: '# Static HTTPS dataset (1 host per line or CSV)\\nphish-login.bad.example\\nmalicious-cdn.evil.example\\ndropper.darknet.example'
    },
    api: {
      def: {
        apiVersion: 'dockwatch.splicedock/v1',
        id: 'rest-threat-api',
        title: 'Authenticated Threat Intel REST API',
        category: 'api',
        fetch: {
          url: 'https://intel.example.org/api/v1/indicators',
          secretRef: 'threat-api-key',
          secretHeader: 'Authorization',
          intervalMs: 1800000,
          maxAgeMs: 43200000,
          timeoutMs: 15000,
          maxBytes: 5242880
        },
        parser: { type: 'json', path: '$.items' },
        defaultLabel: 'suspicious',
        process: {
          language: 'ts',
          source: 'function process(row) {\\n  if (!row || row.status === "inactive") return [];\\n  var label = row.severity === "high" ? "malicious" : "suspicious";\\n  return [{ kind: "host", value: String(row.domain || ""), label: label }];\\n}'
        }
      },
      sample: JSON.stringify({
        items: [
          { id: 'IOC-1', domain: 'c2-node.bad-actor.example', status: 'active', severity: 'high' },
          { id: 'IOC-2', domain: 'relay.grey-net.example', status: 'active', severity: 'medium' },
          { id: 'IOC-3', domain: 'retired.old.example', status: 'inactive', severity: 'high' }
        ]
      }, null, 2)
    },
    feed: {
      def: {
        apiVersion: 'dockwatch.splicedock/v1',
        id: 'osint-advisory-feed',
        title: 'Polling OSINT Package Feed',
        category: 'feed',
        fetch: {
          url: 'https://feeds.example.org/v1/advisories.jsonl',
          secretHeader: 'Authorization',
          intervalMs: 3600000,
          maxAgeMs: 86400000,
          timeoutMs: 20000,
          maxBytes: 8388608
        },
        parser: { type: 'jsonl' },
        defaultLabel: 'malicious',
        process: {
          language: 'ts',
          source: 'function process(row) {\\n  if (!row || row.withdrawn) return [];\\n  var label = row.verdict === "known_bad" ? "malicious" : "suspicious";\\n  return [{ kind: "package", value: String(row.ecosystem) + ":" + String(row.name), label: label }];\\n}'
        }
      },
      sample: '{"id":"ADV-1","ecosystem":"npm","name":"stealer-mcp","verdict":"known_bad"}\\n{"id":"ADV-2","ecosystem":"pypi","name":"typo-client","verdict":"suspect"}\\n{"id":"ADV-3","ecosystem":"npm","name":"retracted-pkg","withdrawn":true}'
    }
  };

  function stopRefresh() {
    var refresh = document.querySelector('meta[http-equiv="refresh"]');
    if (refresh && refresh.parentNode) refresh.parentNode.removeChild(refresh);
  }
  function clearNode(el) {
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
  }
  function say(text, ok) {
    if (msg) {
      msg.className = ok ? 'text-sm text-success empty:hidden' : 'text-sm text-destructive empty:hidden';
      msg.textContent = text;
    }
    if (tableMsg) {
      tableMsg.className = (tableMsg === defaultMsg ? 'mb-2.5' : 'mt-2.5') + ' empty:hidden font-mono text-xs ' + (ok ? 'text-success' : 'text-destructive');
      tableMsg.textContent = text;
    }
  }
  // Messages go next to the control that was used: a featured source has its own card.
  function near(el) {
    var card = el.closest('[data-featured-source]');
    tableMsg = card ? card.querySelector('[data-featured-msg]') : defaultMsg;
  }
  function setEditingRow(id) {
    var editBtns = document.querySelectorAll('[data-source-edit]');
    for (var i = 0; i < editBtns.length; i += 1) {
      var tr = editBtns[i].closest ? editBtns[i].closest('tr') : null;
      if (!tr) continue;
      if (id && editBtns[i].getAttribute('data-source-edit') === id) tr.classList.add('bg-accent/25');
      else tr.classList.remove('bg-accent/25');
    }
  }
  function showEditingBanner(id, shown, activeVer, mode) {
    if (!editBanner || !editLabel) return;
    var activeTxt = activeVer === null || activeVer === undefined ? 'source is off' : 'active v' + String(activeVer);
    var modeTxt = mode ? ' · mode ' + String(mode).toUpperCase() : '';
    editLabel.textContent = 'EDITING custom:' + String(id) + ' ' + shown + ' (' + activeTxt + modeTxt + ')';
    editBanner.classList.remove('hidden');
    editBanner.classList.add('flex');
  }
  function hideEditingBanner() {
    if (!editBanner) return;
    editBanner.classList.add('hidden');
    editBanner.classList.remove('flex');
    setEditingRow(null);
  }
  function focusWizard() {
    if (!wizRoot) return;
    var panelEl = wizRoot.parentElement ? wizRoot.parentElement.parentElement : wizRoot;
    var target = panelEl || wizRoot;
    if (target.scrollIntoView) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    target.classList.add('ring-2', 'ring-primary');
    window.setTimeout(function () { target.classList.remove('ring-2', 'ring-primary'); }, 1400);
  }
  function clearOut() {
    clearNode(errList);
    clearNode(out);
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

  function checkSsrf(raw) {
    var s = String(raw || '').trim();
    if (!s) return { ok: false, reason: 'Endpoint URL is required.' };
    var u;
    try { u = new URL(s); } catch (e) { return { ok: false, reason: 'Invalid URL syntax.' }; }
    if (u.protocol !== 'https:') return { ok: false, reason: 'Only https:// endpoints are allowed.' };
    if (u.username || u.password) return { ok: false, reason: 'Embedded URL credentials are forbidden. Use secretRef.' };
    var h = u.hostname.toLowerCase().replace(/^\\[|\\]$/g, '');
    if (h === 'localhost' || h === 'metadata.google.internal' || /\\.(localhost|local|internal|lan|home\\.arpa)$/.test(h)) {
      return { ok: false, reason: 'Blocked internal hostname "' + h + '".' };
    }
    if (h === '::' || h === '::1' || /^fe[89ab]/.test(h) || /^f[cd]/.test(h) || /^::ffff:/.test(h)) {
      return { ok: false, reason: 'Blocked private/link-local IPv6 address.' };
    }
    var m = /^(\\d+)\\.(\\d+)\\.(\\d+)\\.(\\d+)$/.exec(h);
    if (m) {
      var a = Number(m[1]), b = Number(m[2]);
      if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224) {
        return { ok: false, reason: 'Blocked private, loopback, or metadata IPv4 address (' + h + ').' };
      }
    }
    if (!m && h.indexOf(':') === -1 && h.indexOf('.') === -1) {
      return { ok: false, reason: 'Single-label internal hostname "' + h + '" is blocked.' };
    }
    return { ok: true, host: h };
  }

  function renderSsrfStatus() {
    if (!wizSsrf || !wizUrl) return;
    var res = checkSsrf(wizUrl.value);
    if (res.ok) {
      wizSsrf.className = 'mt-1.5 border border-success/50 bg-success/10 px-2.5 py-1.5 font-mono text-xs text-success';
      wizSsrf.textContent = 'SSRF GUARD PASS · HTTPS public host ' + res.host + ' · redirects refused';
    } else {
      wizSsrf.className = 'mt-1.5 border border-destructive/60 bg-destructive/10 px-2.5 py-1.5 font-mono text-xs text-destructive';
      wizSsrf.textContent = 'SSRF GUARD BLOCKED · ' + res.reason;
    }
  }

  function getPath(obj, path) {
    var p = String(path || '$').trim();
    if (!p || p === '$') return obj;
    var clean = p.indexOf('$.') === 0 ? p.slice(2) : p.indexOf('$') === 0 ? p.slice(1) : p;
    var segs = clean.replace(/\\[(\\d+)\\]/g, '.$1').split('.');
    var cur = obj;
    for (var i = 0; i < segs.length; i += 1) {
      if (!segs[i]) continue;
      if (cur === null || cur === undefined) return undefined;
      cur = cur[segs[i]];
    }
    return cur;
  }

  function transformVal(val, mode) {
    var s = String(val || '').trim();
    if (!s) return '';
    if (mode === 'lowercase') return s.toLowerCase();
    if (mode === 'url-host') {
      try {
        var u = new URL(/^https?:\\/\\//i.test(s) ? s : 'https://' + s);
        return u.hostname.toLowerCase();
      } catch (e) {
        return s.toLowerCase().replace(/^https?:\\/\\//i, '').split('/')[0];
      }
    }
    return s;
  }

  function parseSampleRecords() {
    var rawText = wizSample ? String(wizSample.value || '').trim() : '';
    var pType = wizParser ? wizParser.value : 'text';
    var rows = [];
    if (!rawText) return rows;
    if (pType === 'json') {
      try {
        var parsed = JSON.parse(rawText);
        var arr = wizPath && wizPath.value.trim() ? getPath(parsed, wizPath.value) : parsed;
        rows = Array.isArray(arr) ? arr : (arr !== undefined && arr !== null ? [arr] : []);
      } catch (e) { rows = []; }
    } else if (pType === 'jsonl') {
      var lines = rawText.split(/\\r?\\n/);
      for (var i = 0; i < lines.length; i += 1) {
        var l = lines[i].trim();
        if (!l || l.charAt(0) === '#') continue;
        try { rows.push(JSON.parse(l)); } catch (e) {}
      }
    } else if (pType === 'csv') {
      var clines = rawText.split(/\\r?\\n/).filter(function (x) { var t = x.trim(); return t && t.charAt(0) !== '#'; });
      if (clines.length > 1) {
        var headers = clines[0].split(',').map(function (h) { return h.trim(); });
        for (var c = 1; c < clines.length; c += 1) {
          var cells = clines[c].split(',');
          var obj = {};
          for (var h = 0; h < headers.length; h += 1) obj[headers[h]] = (cells[h] || '').trim();
          rows.push(obj);
        }
      }
    } else {
      var tlines = rawText.split(/\\r?\\n/);
      for (var t = 0; t < tlines.length; t += 1) {
        var tl = tlines[t].trim();
        if (tl && tl.charAt(0) !== '#') rows.push(tl);
      }
    }
    var kind = wizKind ? wizKind.value : 'host';
    var vPath = wizValue ? wizValue.value : '$';
    var tf = wizTransform ? wizTransform.value : 'lowercase';
    return rows.map(function (r, idx) {
      var extracted = getPath(r, vPath);
      var str = typeof extracted === 'string' || typeof extracted === 'number' ? transformVal(extracted, tf) : '';
      return { index: idx, raw: r, kind: kind, value: str };
    });
  }

  function isValidIndicator(kind, val) {
    var s = String(val || '').trim();
    if (!s || /\\s/.test(s)) return false;
    if (kind === 'host') return /^[a-z0-9_.-]+$/.test(s.toLowerCase()) && s.indexOf('.') !== -1;
    return s.indexOf(':') > 0;
  }

  function renderSamplePreview() {
    if (!wizPreviewBody) return;
    clearNode(wizPreviewBody);
    var pType = wizParser ? wizParser.value : 'text';
    var rawText = wizSample ? String(wizSample.value || '').trim() : '';
    if (pType === 'text' && (rawText.charAt(0) === '{' || rawText.charAt(0) === '[')) {
      var warnTr = document.createElement('tr');
      var warnTd = document.createElement('td');
      warnTd.colSpan = 3;
      warnTd.className = 'px-2.5 py-2 text-warning';
      warnTd.textContent = 'Payload looks like JSON, but format is TEXT (line-by-line). Switch Payload Format to JSON or JSONL.';
      warnTr.appendChild(warnTd);
      wizPreviewBody.appendChild(warnTr);
      if (wizPreviewCount) wizPreviewCount.textContent = 'format mismatch';
      return;
    }
    var recs = parseSampleRecords();
    var pMode = wizProcMode ? wizProcMode.value : 'none';
    var validCount = 0;
    for (var i = 0; i < recs.length; i += 1) {
      var rec = recs[i];
      var tr = document.createElement('tr');
      tr.className = 'border-b border-border';
      var tdIdx = document.createElement('td');
      tdIdx.className = 'px-2 py-1.5 text-faint';
      tdIdx.textContent = String(i + 1);
      var tdVal = document.createElement('td');
      if (pMode === 'process') {
        validCount += 1;
        tdVal.className = 'px-2 py-1.5 text-info';
        tdVal.textContent = '→ process(row)';
      } else {
        var ok = isValidIndicator(rec.kind, rec.value);
        if (ok) validCount += 1;
        tdVal.className = ok ? 'px-2 py-1.5 text-primary' : 'px-2 py-1.5 text-destructive';
        tdVal.textContent = ok ? rec.kind + ':' + rec.value : 'dropped (invalid ' + rec.kind + ')';
      }
      var tdRaw = document.createElement('td');
      tdRaw.className = 'max-w-[220px] truncate px-2 py-1.5 text-[11px] text-faint';
      tdRaw.textContent = typeof rec.raw === 'string' ? rec.raw : JSON.stringify(rec.raw);
      tr.appendChild(tdIdx);
      tr.appendChild(tdVal);
      tr.appendChild(tdRaw);
      wizPreviewBody.appendChild(tr);
    }
    if (wizPreviewCount) wizPreviewCount.textContent = String(validCount) + ' / ' + String(recs.length) + ' valid rows';
  }

  function toYamlPreview(def) {
    var lines = [];
    lines.push('apiVersion: ' + String(def.apiVersion || 'dockwatch.splicedock/v1'));
    lines.push('id: ' + String(def.id || ''));
    lines.push('title: ' + JSON.stringify(String(def.title || '')));
    if (def.category) lines.push('category: ' + String(def.category));
    lines.push('fetch:');
    lines.push('  url: ' + String((def.fetch && def.fetch.url) || ''));
    if (def.fetch && def.fetch.secretRef) {
      lines.push('  secretRef: ' + String(def.fetch.secretRef));
      if (def.fetch.secretHeader) lines.push('  secretHeader: ' + String(def.fetch.secretHeader));
    }
    if (def.fetch && def.fetch.signature) {
      lines.push('  signature:');
      lines.push('    algorithm: ' + String(def.fetch.signature.algorithm));
      lines.push('    url: ' + String(def.fetch.signature.url));
      lines.push('    keyId: ' + String(def.fetch.signature.keyId));
    }
    if (def.fetch) {
      lines.push('  intervalMs: ' + String(def.fetch.intervalMs || 3600000));
      lines.push('  maxAgeMs: ' + String(def.fetch.maxAgeMs || 86400000));
      lines.push('  timeoutMs: ' + String(def.fetch.timeoutMs || 15000));
      lines.push('  maxBytes: ' + String(def.fetch.maxBytes || 5242880));
      if (typeof def.fetch.maxVanishFraction === 'number') {
        lines.push('  maxVanishFraction: ' + String(def.fetch.maxVanishFraction));
      }
    }
    lines.push('parser:');
    if (def.parser) {
      lines.push('  type: ' + String(def.parser.type || 'text'));
      if (def.parser.path) lines.push('  path: ' + JSON.stringify(String(def.parser.path)));
      if (def.parser.delimiter) lines.push('  delimiter: ' + JSON.stringify(String(def.parser.delimiter)));
    }
    if (def.mapping) {
      lines.push('mapping:');
      lines.push('  kind: ' + String(def.mapping.kind || 'host'));
      lines.push('  value: ' + JSON.stringify(String(def.mapping.value || '$')));
      lines.push('  transform: ' + String(def.mapping.transform || 'none'));
      if (def.mapping.externalId) lines.push('  externalId: ' + JSON.stringify(String(def.mapping.externalId)));
    }
    lines.push('defaultLabel: ' + String(def.defaultLabel || 'suspicious'));
    if (def.process && def.process.source) {
      lines.push('process:');
      lines.push('  language: ts');
      lines.push('  source: |');
      var pl = String(def.process.source).split('\\n');
      for (var p = 0; p < pl.length; p += 1) lines.push('    ' + pl[p]);
    } else if (def.classify && def.classify.source) {
      lines.push('classify:');
      lines.push('  language: ts');
      lines.push('  source: |');
      var cl = String(def.classify.source).split('\\n');
      for (var i = 0; i < cl.length; i += 1) lines.push('    ' + cl[i]);
    }
    return lines.join('\\n');
  }

  function buildDefFromWizard() {
    var pType = wizParser ? wizParser.value : 'text';
    var parserObj = { type: pType };
    if (pType === 'json') parserObj.path = (wizPath && wizPath.value.trim()) || '$';
    if (pType === 'csv') parserObj.delimiter = ',';

    var fetchObj = {
      url: wizUrl ? wizUrl.value.trim() : '',
      secretHeader: (wizSecretHdr && wizSecretHdr.value.trim()) || 'Authorization',
      intervalMs: Math.max(1, Number((wizInterval && wizInterval.value) || 60)) * 60000,
      maxAgeMs: Math.max(1, Number((wizMaxAge && wizMaxAge.value) || 24)) * 3600000,
      timeoutMs: 15000,
      maxBytes: 16777216
    };
    if (wizSecretRef && wizSecretRef.value.trim()) {
      fetchObj.secretRef = wizSecretRef.value.trim();
    }
    if (preservedSignature) {
      fetchObj.signature = preservedSignature;
    }

    var pMode = wizProcMode ? wizProcMode.value : 'none';
    var def = {
      apiVersion: 'dockwatch.splicedock/v1',
      id: wizId ? wizId.value.trim().toLowerCase() : '',
      title: wizTitle ? wizTitle.value.trim() : '',
      category: currentCategory,
      fetch: fetchObj,
      parser: parserObj,
      defaultLabel: wizDefaultLabel ? wizDefaultLabel.value : 'suspicious'
    };

    if (pMode === 'process' && wizClassify && wizClassify.value.trim()) {
      def.process = { language: 'ts', source: wizClassify.value };
    } else {
      def.mapping = {
        kind: wizKind ? wizKind.value : 'host',
        value: (wizValue && wizValue.value.trim()) || '$',
        transform: wizTransform ? wizTransform.value : 'lowercase'
      };
      if (preservedExternalId) def.mapping.externalId = preservedExternalId;
      if (preservedAttributes) def.mapping.attributes = preservedAttributes;
      if (pMode === 'classify' && wizClassify && wizClassify.value.trim()) {
        def.classify = { language: 'ts', source: wizClassify.value };
      }
    }
    return def;
  }

  function highlightCategory(cat) {
    currentCategory = cat;
    document.querySelectorAll('[data-dw-preset]').forEach(function (c) {
      c.className = c.getAttribute('data-dw-preset') === cat
        ? 'flex flex-col justify-between rounded-xl border border-primary bg-accent/40 p-4 text-left transition-colors'
        : 'flex flex-col justify-between rounded-xl border border-border bg-background p-4 text-left transition-colors hover:bg-secondary';
    });
  }

  function syncFromWizard() {
    if (wizPathWrap && wizParser) {
      if (wizParser.value === 'json') wizPathWrap.classList.remove('hidden');
      else wizPathWrap.classList.add('hidden');
    }
    if (wizClassify && wizProcMode) {
      wizClassify.disabled = wizProcMode.value === 'none';
    }
    renderSsrfStatus();
    renderSamplePreview();
    var def = buildDefFromWizard();
    editor.value = JSON.stringify(def, null, 2);
    if (wizYaml) wizYaml.textContent = toYamlPreview(def);
    announce('dw-wiz-context');
  }

  function populateWizardFromDef(def) {
    if (!def || typeof def !== 'object') return;
    if (def.category && PRESETS[def.category]) highlightCategory(def.category);
    preservedSignature = def.fetch && def.fetch.signature ? def.fetch.signature : undefined;
    preservedExternalId = def.mapping && def.mapping.externalId ? def.mapping.externalId : undefined;
    preservedAttributes = def.mapping && def.mapping.attributes ? def.mapping.attributes : undefined;
    if (wizId) wizId.value = def.id || '';
    if (wizTitle) wizTitle.value = def.title || '';
    if (wizUrl) wizUrl.value = (def.fetch && def.fetch.url) || '';
    if (wizSecretRef) wizSecretRef.value = (def.fetch && def.fetch.secretRef) || '';
    if (wizSecretHdr) wizSecretHdr.value = (def.fetch && def.fetch.secretHeader) || 'Authorization';
    if (wizInterval && def.fetch && def.fetch.intervalMs) wizInterval.value = String(Math.max(1, Math.round(def.fetch.intervalMs / 60000)));
    if (wizMaxAge && def.fetch && def.fetch.maxAgeMs) wizMaxAge.value = String(Math.max(1, Math.round(def.fetch.maxAgeMs / 3600000)));
    if (wizParser && def.parser && def.parser.type) wizParser.value = def.parser.type;
    if (wizPath) wizPath.value = (def.parser && def.parser.path) || '$';
    if (wizKind && def.mapping && def.mapping.kind) wizKind.value = def.mapping.kind;
    if (wizValue && def.mapping && def.mapping.value) wizValue.value = def.mapping.value;
    if (wizTransform && def.mapping && def.mapping.transform) wizTransform.value = def.mapping.transform;
    if (wizDefaultLabel && def.defaultLabel) wizDefaultLabel.value = def.defaultLabel;
    if (def.process && def.process.source) {
      if (wizProcMode) wizProcMode.value = 'process';
      if (wizClassify) { wizClassify.value = def.process.source; wizClassify.disabled = false; }
    } else if (def.classify && def.classify.source) {
      if (wizProcMode) wizProcMode.value = 'classify';
      if (wizClassify) { wizClassify.value = def.classify.source; wizClassify.disabled = false; }
    } else {
      if (wizProcMode) wizProcMode.value = 'none';
      if (wizClassify) { wizClassify.value = ''; wizClassify.disabled = true; }
    }
    if (wizPathWrap && wizParser) {
      if (wizParser.value === 'json') wizPathWrap.classList.remove('hidden');
      else wizPathWrap.classList.add('hidden');
    }
    renderSsrfStatus();
    renderSamplePreview();
    if (wizYaml) wizYaml.textContent = toYamlPreview(def);
    announce('dw-wiz-code-set');
    announce('dw-wiz-context');
  }

  // Stepper navigation
  var curStep = 0;
  var STEP_ACTIVE = 'flex w-full items-center justify-between rounded-lg border border-primary bg-primary px-3 py-2 text-left text-[13.5px] font-semibold text-primary-foreground transition-colors';
  var STEP_IDLE = 'flex w-full items-center justify-between rounded-lg border border-border bg-background px-3 py-2 text-left text-[13.5px] text-muted-foreground hover:bg-secondary transition-colors';

  function setStep(idx) {
    curStep = Math.max(0, Math.min(3, idx));
    var btns = document.querySelectorAll('[data-dw-wiz-step]');
    var panes = document.querySelectorAll('[data-dw-wiz-pane]');
    for (var i = 0; i < btns.length; i += 1) {
      btns[i].className = Number(btns[i].getAttribute('data-dw-wiz-step')) === curStep ? STEP_ACTIVE : STEP_IDLE;
    }
    for (var p = 0; p < panes.length; p += 1) {
      if (Number(panes[p].getAttribute('data-dw-wiz-pane')) === curStep) panes[p].classList.remove('hidden');
      else panes[p].classList.add('hidden');
    }
    if (wizPrev) wizPrev.disabled = curStep === 0;
    if (wizNext) {
      if (curStep === 3) wizNext.classList.add('hidden');
      else wizNext.classList.remove('hidden');
    }
    if (wizStepLabel) wizStepLabel.textContent = 'Step ' + String(curStep + 1) + ' of 4';
    if (curStep === 1) renderSamplePreview();
    if (curStep === 3) {
      var parsed = parse();
      if (parsed.ok && wizYaml) wizYaml.textContent = toYamlPreview(parsed.value);
    }
  }

  document.querySelectorAll('[data-dw-wiz-step]').forEach(function (el) {
    el.addEventListener('click', function () { setStep(Number(el.getAttribute('data-dw-wiz-step'))); });
  });
  if (wizPrev) wizPrev.addEventListener('click', function () { setStep(curStep - 1); });
  if (wizNext) wizNext.addEventListener('click', function () { setStep(curStep + 1); });

  function resetToNewSource() {
    stopRefresh();
    hideEditingBanner();
    clearOut();
    preservedSignature = undefined;
    preservedExternalId = undefined;
    preservedAttributes = undefined;
    highlightCategory('static-dataset');
    if (wizSample) wizSample.value = PRESETS['static-dataset'].sample;
    populateWizardFromDef(PRESETS['static-dataset'].def);
    syncFromWizard();
    setStep(0);
    say('', true);
  }

  if (openStep1Btn) openStep1Btn.addEventListener('click', function () {
    setStep(0);
    focusWizard();
  });
  if (resetNewBtn) resetNewBtn.addEventListener('click', function () {
    resetToNewSource();
    focusWizard();
  });

  var jumpBtn = document.getElementById('dw-wizard-jump');
  if (jumpBtn) jumpBtn.addEventListener('click', function () {
    resetToNewSource();
    focusWizard();
  });

  // Category cards
  document.querySelectorAll('[data-dw-preset]').forEach(function (el) {
    el.addEventListener('click', function () {
      var key = el.getAttribute('data-dw-preset');
      var preset = key && PRESETS[key];
      if (!preset) return;
      stopRefresh();
      highlightCategory(key);
      if (wizSample) wizSample.value = preset.sample;
      populateWizardFromDef(preset.def);
      syncFromWizard();
    });
  });

  document.querySelectorAll('[data-dw-ssrf-demo]').forEach(function (el) {
    el.addEventListener('click', function () {
      if (!wizUrl) return;
      stopRefresh();
      wizUrl.value = el.getAttribute('data-dw-ssrf-demo') || '';
      syncFromWizard();
    });
  });

  if (wizParser) {
    wizParser.addEventListener('change', function () {
      if (wizSample && isDefaultSample(wizSample.value)) {
        wizSample.value = sampleForFormat(wizParser.value);
      }
      if (wizValue) {
        if (wizParser.value === 'text') wizValue.value = '$';
        else if (wizParser.value === 'csv' && wizValue.value === '$') wizValue.value = '$.host';
        else if ((wizParser.value === 'json' || wizParser.value === 'jsonl') && wizValue.value === '$') wizValue.value = '$.domain';
      }
    });
  }

  var wizInputs = [wizId, wizTitle, wizUrl, wizSecretRef, wizSecretHdr, wizInterval, wizMaxAge, wizParser, wizPath, wizKind, wizValue, wizTransform, wizProcMode, wizDefaultLabel, wizClassify];
  for (var wi = 0; wi < wizInputs.length; wi += 1) {
    if (!wizInputs[wi]) continue;
    wizInputs[wi].addEventListener('input', function () { stopRefresh(); syncFromWizard(); });
    wizInputs[wi].addEventListener('change', function () { stopRefresh(); syncFromWizard(); });
  }
  if (wizSample) wizSample.addEventListener('input', function () { stopRefresh(); renderSamplePreview(); announce('dw-wiz-context'); });

  // Sample OSINT processor / classifier preview. The code runs on the SERVER, in the same
  // sandbox a live source uses (POST /admin/dockwatch/sources/dry-run); the browser never
  // evaluates it. The editor bundle (/admin/sources-editor.js) reads wizardContext() through
  // window.__dwWiz and listens for dw-wiz-context / dw-wiz-code-set.
  function wizardContext() {
    var def = buildDefFromWizard();
    var pMode = wizProcMode ? wizProcMode.value : 'none';
    return {
      mode: pMode === 'process' ? 'process' : pMode === 'classify' ? 'classify' : 'map',
      source: wizClassify ? String(wizClassify.value || '') : '',
      parser: def.parser,
      sample: wizSample ? String(wizSample.value || '') : '',
      mapping: def.mapping,
      defaultLabel: def.defaultLabel
    };
  }
  function announce(name) {
    try { document.dispatchEvent(new CustomEvent(name)); } catch (e) {}
  }
  window.__dwWiz = { context: wizardContext, records: parseSampleRecords };

  var DROP_TEXT = {
    result_too_large: 'result too large',
    not_json: 'result not JSON-serialisable',
    not_object: 'returned a primitive, not an object/array',
    bad_kind: 'kind must be "host" or "package"',
    value_not_string: 'value must be a non-empty string',
    cap_256: 'more than 256 indicators in one row',
    host_invalid: 'value is not a valid host',
    package_invalid: 'value is not a valid package',
    mapping_empty: 'mapping found no value in this row'
  };
  var OUTCOME_TEXT = { threw: 'threw an exception', timeout: 'timed out', limit: 'hit the memory/stack limit' };

  function labelClass(label) {
    return label === 'malicious' ? 'uppercase text-destructive' : label === 'suspicious' ? 'uppercase text-warning' : label === 'informational' ? 'uppercase text-info' : 'uppercase text-faint';
  }
  function renderDryRunRow(row) {
    var box = document.createElement('div');
    box.className = 'border-b border-border py-1.5 last:border-b-0';
    var head = document.createElement('div');
    head.className = 'text-[11.5px] text-muted-foreground';
    var headText = 'row ' + String(row.index + 1);
    if (row.outcome !== 'ok') headText += ' · ' + (OUTCOME_TEXT[row.outcome] || row.outcome);
    if (row.coerced > 0) headText += ' · ' + String(row.coerced) + ' label(s) coerced to unknown';
    head.textContent = headText;
    if (row.outcome !== 'ok') head.className = 'text-[11.5px] text-destructive';
    box.appendChild(head);
    for (var e = 0; e < row.emitted.length; e += 1) {
      var it = row.emitted[e];
      var line = document.createElement('div');
      line.className = 'flex items-center justify-between gap-2';
      var left = document.createElement('span');
      left.className = 'break-all';
      left.textContent = it.kind + ':' + it.value;
      var right = document.createElement('span');
      right.className = labelClass(it.label);
      right.textContent = it.label;
      line.appendChild(left);
      line.appendChild(right);
      box.appendChild(line);
    }
    for (var d = 0; d < row.drops.length; d += 1) {
      var drop = document.createElement('div');
      drop.className = 'text-[11.5px] text-warning';
      drop.textContent = 'dropped: ' + (DROP_TEXT[row.drops[d]] || row.drops[d]);
      box.appendChild(drop);
    }
    if (row.emitted.length === 0 && row.drops.length === 0 && row.outcome === 'ok') {
      var none = document.createElement('div');
      none.className = 'text-[11.5px] text-faint';
      none.textContent = 'no indicators';
      box.appendChild(none);
    }
    return box;
  }
  function renderDryRun(res, j) {
    clearNode(wizClassifyOut);
    if (!res.ok || !j || j.ok !== true) {
      wizClassifyOut.textContent = 'Sample run failed: ' + (res.ok && j && j.error ? String(j.error) : why(res, j));
      if (wizClassifySummary) wizClassifySummary.textContent = '';
      return;
    }
    var counts = { malicious: 0, suspicious: 0, informational: 0, ignore: 0, unknown: 0 };
    for (var r = 0; r < j.rows.length; r += 1) {
      for (var e = 0; e < j.rows[r].emitted.length; e += 1) {
        var lbl = j.rows[r].emitted[e].label;
        counts[lbl] = (counts[lbl] || 0) + 1;
      }
      wizClassifyOut.appendChild(renderDryRunRow(j.rows[r]));
    }
    if (j.rows.length === 0) wizClassifyOut.textContent = 'The sample has no rows.';
    if (wizClassifySummary) {
      wizClassifySummary.textContent = 'rows ' + j.totals.rows + ' · malicious ' + counts.malicious + ' · suspicious ' + counts.suspicious + ' · info ' + counts.informational + ' · ignored/unknown ' + (counts.ignore + counts.unknown) + ' · dropped ' + j.totals.dropped + ' · failed ' + j.totals.failed + (j.truncated ? ' · first ' + j.totals.rows + ' rows only' : '');
    }
  }
  var runSampleBtn = document.getElementById('dw-wiz-run-sample');
  if (runSampleBtn) runSampleBtn.addEventListener('click', function () {
    if (!wizClassifyOut) return;
    clearNode(wizClassifyOut);
    wizClassifyOut.textContent = 'Running the sample in the server sandbox…';
    runSampleBtn.disabled = true;
    send('/admin/dockwatch/sources/dry-run', 'POST', wizardContext())
      .then(function (r) {
        return handle(r, renderDryRun);
      })
      .catch(function () { wizClassifyOut.textContent = 'Could not reach the gateway.'; })
      .then(function () { runSampleBtn.disabled = false; });
  });

  var copyYamlBtn = document.getElementById('dw-wiz-copy-yaml');
  if (copyYamlBtn) copyYamlBtn.addEventListener('click', function () {
    if (wizYaml && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(wizYaml.textContent || '');
      say('Copied manifest YAML to clipboard.', true);
    }
  });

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
  // Why the gateway refused a request.
  function why(res, j) { return j && j.error && j.error.message ? String(j.error.message) : 'HTTP ' + res.status; }
  // A test that ran and failed: a mistake in the definition, or a list that could not be read.
  function showProblem(j) {
    if (Array.isArray(j.details)) { showErrors(j.details); say('The definition is not valid.', false); }
    else say(String(j.error) + (j.reason ? ': ' + String(j.reason) : '') + '.', false);
  }

  // Initialize wizard from starter template in editor if present, else static-dataset preset
  var initialParsed = parse();
  if (initialParsed.ok && initialParsed.value && typeof initialParsed.value === 'object') {
    var initFmt = (initialParsed.value.parser && initialParsed.value.parser.type) || 'text';
    if (wizSample) wizSample.value = sampleForFormat(initFmt);
    populateWizardFromDef(initialParsed.value);
  } else {
    if (wizSample) wizSample.value = PRESETS['static-dataset'].sample;
    populateWizardFromDef(PRESETS['static-dataset'].def);
    syncFromWizard();
  }

  editor.addEventListener('input', function () {
    stopRefresh();
    var p = parse();
    if (p.ok && wizYaml) wizYaml.textContent = toYamlPreview(p.value);
  });

  var validateBtn = document.getElementById('dockwatch-source-validate');
  if (validateBtn) validateBtn.addEventListener('click', function () {
    clearOut();
    var p = parse();
    if (!p.ok) { say('Definition is not valid JSON.', false); return; }
    send('/admin/dockwatch/sources/test', 'POST', p.value).then(function (r) {
      return handle(r, function (res, j) {
        if (!res.ok) { say('Could not validate the definition: ' + why(res, j), false); }
        else if (j.ok === true) { say('Valid — ' + String(j.indicators) + ' indicators.', true); }
        else showProblem(j);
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
        if (!res.ok) { say('Could not test the definition: ' + why(res, j), false); return; }
        if (j.ok !== true) { showProblem(j); return; }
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
        if (!res.ok || !j || j.ok !== true) { say('Could not save the definition: ' + why(res, j), false); return; }
        say('Saved version ' + String(j.version) + '. Reloading…', true);
        window.location.reload();
      });
    }).catch(unreachable);
  });

  function loadSource(id, button, version) {
    stopRefresh();
    clearOut();
    var origText = button ? button.textContent : 'Edit / YAML';
    if (button) {
      button.disabled = true;
      button.textContent = 'Loading…';
    }
    say('Loading ' + id + '…', true);
    fetch('/admin/dockwatch/sources/' + encodeURIComponent(id) + (version ? '?version=' + encodeURIComponent(version) : ''), { credentials: 'same-origin', redirect: 'manual' })
      .then(function (r) {
        if (r.type === 'opaqueredirect') { say('Session expired. Reload the page and sign in again.', false); return; }
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok || !j || typeof j !== 'object' || !j.definition) {
            say('Could not load ' + id + ' (HTTP ' + r.status + ').', false);
            return;
          }
          editor.value = JSON.stringify(j.definition, null, 2);
          if (wizSample && isDefaultSample(wizSample.value)) {
            var loadedFmt = (j.definition && j.definition.parser && j.definition.parser.type) || 'text';
            wizSample.value = sampleForFormat(loadedFmt);
          }
          populateWizardFromDef(j.definition);
          setEditingRow(String(j.id || id));
          var author = '';
          var versions = Array.isArray(j.versions) ? j.versions : [];
          for (var v = 0; v < versions.length; v += 1) {
            if (versions[v].version === j.definitionVersion) author = ' by ' + String(versions[v].author);
          }
          var shown = j.definitionVersion === 0 ? 'the built-in definition' : 'v' + String(j.definitionVersion) + author;
          showEditingBanner(j.id || id, shown, j.activeVersion, j.mode);
          setStep(3);
          focusWizard();
          say('Loaded ' + String(j.id) + ' ' + shown + (j.definitionVersion === j.activeVersion ? ', the active version.' : ', not active.'), true);
        });
      })
      .catch(unreachable)
      .then(function () {
        if (button) {
          button.disabled = false;
          button.textContent = origText;
        }
      });
  }

  var edits = document.querySelectorAll('[data-source-edit]');
  for (var e = 0; e < edits.length; e += 1) {
    (function (el) {
      el.addEventListener('click', function () {
        var id = el.getAttribute('data-source-edit');
        near(el);
        if (id) loadSource(id, el, el.getAttribute('data-source-version'));
      });
    })(edits[e]);
  }

  function act(url, button) {
    near(button);
    button.disabled = true;
    send(url, 'POST').then(function (r) {
      return handle(r, function (res, j) {
        if (!res.ok) { say('The change was refused: ' + why(res, j), false); button.disabled = false; return; }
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
        var mode = el.getAttribute('data-mode');
        if (mode !== 'audit' && !window.confirm('Activate version ' + version + ' of ' + id + '? The source is in ' + mode + ' mode, so its findings are enforced.')) return;
        near(el);
        el.disabled = true;
        send('/admin/dockwatch/sources/' + encodeURIComponent(id) + '/activate', 'POST', { version: version }).then(function (r) {
          return handle(r, function (res, j) {
            if (!res.ok) { say('Could not activate the source: ' + why(res, j), false); el.disabled = false; return; }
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

  var switches = document.querySelectorAll('[data-featured-switch]');
  for (var w = 0; w < switches.length; w += 1) {
    (function (el) {
      el.addEventListener('click', function () {
        var id = el.getAttribute('data-featured-switch');
        var next = el.getAttribute('aria-checked') !== 'true';
        var mode = el.getAttribute('data-mode');
        if (!id) return;
        near(el);
        if (next && mode !== 'audit' && !window.confirm('Switch ' + id + ' on? It is in ' + mode + ' mode, so its findings are enforced.')) return;
        el.disabled = true;
        send('/admin/dockwatch/sources/' + encodeURIComponent(id) + '/enabled', 'PUT', { enabled: next }).then(function (r) {
          return handle(r, function (res, j) {
            if (!res.ok) { say('Could not switch the source: ' + why(res, j), false); el.disabled = false; return; }
            window.location.reload();
          });
        }).catch(function () { el.disabled = false; unreachable(); });
      });
    })(switches[w]);
  }

  // The list of a source that was just switched on arrives within seconds, and then the skills are compared with it.
  var waiting = document.querySelector('[data-featured-wait]');
  if (waiting) {
    var looks = 0;
    var lookTimer = setInterval(function () {
      looks += 1;
      if (looks > 15) {
        clearInterval(lookTimer);
        waiting.textContent = waiting.getAttribute('data-late');
        return;
      }
      fetch('/admin/dockwatch/sources', { credentials: 'same-origin', redirect: 'manual' }).then(function (r) {
        return r.ok ? r.json() : [];
      }).then(function (all) {
        for (var s = 0; s < all.length; s += 1) {
          if (all[s].id !== waiting.getAttribute('data-featured-wait')) continue;
          var ready = all[s].snapshot && all[s].snapshot.fetchedAt && all[s].featured && all[s].featured.mentions !== null;
          var wizard = document.getElementById('dw-source-wizard');
          // Not while somebody writes in the wizard: a reload would lose the text.
          if (ready && !(wizard && wizard.contains(document.activeElement))) { clearInterval(lookTimer); window.location.reload(); }
        }
      }).catch(function () { /* the next look tries again */ });
    }, 2000);
  }

  var modes = document.querySelectorAll('[data-source-mode]');
  for (var m = 0; m < modes.length; m += 1) {
    (function (el) {
      el.addEventListener('change', function () {
        var id = el.getAttribute('data-source-mode');
        var next = String(el.value);
        var prev = el.getAttribute('data-mode') || 'audit';
        if (!id) return;
        near(el);
        if ((next === 'review' || next === 'block') && !window.confirm('Promote ' + id + ' to ' + next + '? Its findings are enforced from now on.')) {
          el.value = prev;
          return;
        }
        el.disabled = true;
        send('/admin/dockwatch/sources/' + encodeURIComponent(id) + '/mode', 'PUT', { mode: next, confirm: next !== 'audit' }).then(function (r) {
          return handle(r, function (res, j) {
            if (!res.ok) { say('Could not change the mode: ' + why(res, j), false); el.value = prev; el.disabled = false; return; }
            window.location.reload();
          });
        }).catch(function () { el.value = prev; el.disabled = false; unreachable(); });
      });
    })(modes[m]);
  }
})();`;
