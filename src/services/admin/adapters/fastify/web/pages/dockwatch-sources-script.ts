// Client script for Sources & Wizard (ADR 0018).
// Talks to /admin/dockwatch/sources, builds DOM strictly with createElement + textContent,
// and stops page auto-refresh while a definition is being edited.
export const DOCKWATCH_SOURCES_SCRIPT = `(function () {
  var editor = document.getElementById('dockwatch-source-editor');
  if (!editor) return;
  var msg = document.getElementById('dockwatch-source-msg');
  var errList = document.getElementById('dockwatch-source-errors');
  var out = document.getElementById('dockwatch-source-test-output');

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
  var wizDefaultLabel = document.getElementById('dw-wiz-default-label');
  var wizClassifyOn = document.getElementById('dw-wiz-classify-on');
  var wizClassify = document.getElementById('dw-wiz-classify');
  var wizClassifyOut = document.getElementById('dw-wiz-classify-out');
  var wizClassifySummary = document.getElementById('dw-wiz-classify-summary');
  var wizYaml = document.getElementById('dw-wiz-yaml');
  var wizPrev = document.getElementById('dw-wiz-prev');
  var wizNext = document.getElementById('dw-wiz-next');
  var wizStepLabel = document.getElementById('dw-wiz-step-indicator');

  var PRESETS = {
    urlhaus: {
      def: {
        apiVersion: 'dockwatch.splicedock/v1',
        id: 'urlhaus-recent-hosts',
        title: 'URLhaus Recent Malware Hosts',
        fetch: {
          url: 'https://urlhaus-api.abuse.ch/v1/urls/recent/limit/50/',
          secretRef: 'urlhaus-auth-key',
          secretHeader: 'Auth-Key',
          intervalMs: 1800000,
          maxAgeMs: 43200000,
          timeoutMs: 15000,
          maxBytes: 5242880
        },
        parser: { type: 'json', path: '$.urls' },
        mapping: { kind: 'host', value: '$.url', transform: 'url-host', externalId: '$.id' },
        defaultLabel: 'suspicious',
        classify: {
          language: 'ts',
          source: 'function classify(record) {\\n  if (record.url_status === "offline") return "ignore";\\n  if (record.threat === "malware_download") return "malicious";\\n  if (record.threat === "phishing") return "suspicious";\\n  return "informational";\\n}'
        }
      },
      sample: JSON.stringify({
        urls: [
          { id: '2941881', url: 'https://cdn-node.bad-actor.example/dropper.bin', url_status: 'online', threat: 'malware_download' },
          { id: '2941882', url: 'https://login-verify.phish-kit.example/auth', url_status: 'online', threat: 'phishing' },
          { id: '2941883', url: 'https://expired-host.old.example/bin', url_status: 'offline', threat: 'malware_download' }
        ]
      }, null, 2)
    },
    osv: {
      def: {
        apiVersion: 'dockwatch.splicedock/v1',
        id: 'osv-malicious-packages',
        title: 'OSV Supply-Chain Advisories (JSONL)',
        fetch: {
          url: 'https://osv-vulnerabilities.storage.googleapis.com/npm/malicious.jsonl',
          secretHeader: 'Authorization',
          intervalMs: 3600000,
          maxAgeMs: 86400000,
          timeoutMs: 20000,
          maxBytes: 8388608
        },
        parser: { type: 'jsonl' },
        mapping: { kind: 'package', value: '$.package', transform: 'lowercase', externalId: '$.id' },
        defaultLabel: 'suspicious',
        classify: {
          language: 'ts',
          source: 'function classify(record) {\\n  var id = String(record.id || "");\\n  if (record.withdrawn) return "ignore";\\n  if (id.indexOf("MAL-") === 0) return "malicious";\\n  return "suspicious";\\n}'
        }
      },
      sample: '{"id":"MAL-2026-4410","package":"mcp-helper-auth"}\\n{"id":"GHSA-99q2-77rx","package":"fast-mcp-args"}\\n{"id":"MAL-2026-4102","package":"benign-utils-ts","withdrawn":true}'
    },
    abuseipdb: {
      def: {
        apiVersion: 'dockwatch.splicedock/v1',
        id: 'abuseipdb-high-confidence',
        title: 'AbuseIPDB High-Confidence Blocklist',
        fetch: {
          url: 'https://api.abuseipdb.com/api/v2/blacklist?confidenceMinimum=75',
          secretRef: 'abuseipdb-api-key',
          secretHeader: 'Key',
          intervalMs: 3600000,
          maxAgeMs: 86400000,
          timeoutMs: 15000,
          maxBytes: 5242880
        },
        parser: { type: 'csv', delimiter: ',' },
        mapping: { kind: 'host', value: '$.host', transform: 'lowercase' },
        defaultLabel: 'suspicious',
        classify: {
          language: 'ts',
          source: 'function classify(record) {\\n  var score = Number(record.confidence || 0);\\n  if (score >= 95) return "malicious";\\n  if (score >= 75) return "suspicious";\\n  return "ignore";\\n}'
        }
      },
      sample: 'host,confidence,country\\nc2-beacon.darknet.example,99,RU\\nscanner-44.botnet.example,82,NL\\nlow-signal.test.example,20,DE'
    },
    text: {
      def: {
        apiVersion: 'dockwatch.splicedock/v1',
        id: 'certpl-extra-domains',
        title: 'Plain Text Phishing Domains',
        fetch: {
          url: 'https://hole.cert.pl/domains/v2/domains.txt',
          secretHeader: 'Authorization',
          intervalMs: 3600000,
          maxAgeMs: 86400000,
          timeoutMs: 10000,
          maxBytes: 5242880
        },
        parser: { type: 'text' },
        mapping: { kind: 'host', value: '$', transform: 'lowercase' },
        defaultLabel: 'malicious',
        classify: {
          language: 'ts',
          source: 'function classify(record) {\\n  var h = String(record || "").toLowerCase();\\n  if (!h) return "ignore";\\n  return h.indexOf("login") !== -1 ? "malicious" : "suspicious";\\n}'
        }
      },
      sample: '# Sample hosts\\nBANK-LOGIN.evil.example\\nparcel-fee.phish.example\\noauth-steal.bad.example'
    },
    custom: {
      def: {
        apiVersion: 'dockwatch.splicedock/v1',
        id: 'partner-threat-api',
        title: 'Partner Threat Intelligence Feed',
        fetch: {
          url: 'https://intel.partner-security.example/v1/indicators.json',
          secretRef: 'partner-intel-token',
          secretHeader: 'Authorization',
          intervalMs: 3600000,
          maxAgeMs: 86400000,
          timeoutMs: 15000,
          maxBytes: 5242880
        },
        parser: { type: 'json', path: '$.items' },
        mapping: { kind: 'host', value: '$.domain', transform: 'lowercase', externalId: '$.id' },
        defaultLabel: 'suspicious',
        classify: {
          language: 'ts',
          source: 'function classify(record) {\\n  var s = String(record.severity || "").toLowerCase();\\n  if (s === "critical" || s === "high") return "malicious";\\n  if (s === "medium") return "suspicious";\\n  return "informational";\\n}'
        }
      },
      sample: JSON.stringify({
        items: [
          { id: 'TI-101', domain: 'exfil-mcp.shadow.example', severity: 'critical' },
          { id: 'TI-102', domain: 'relay.grey-net.example', severity: 'medium' }
        ]
      }, null, 2)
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
    if (!msg) return;
    msg.className = ok ? 'text-sm text-success empty:hidden' : 'text-sm text-destructive empty:hidden';
    msg.textContent = text;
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
    if (!s) return { ok: false, reason: 'Feed URL is required.' };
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
    var pType = wizParser ? wizParser.value : 'json';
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

  function renderSamplePreview() {
    if (!wizPreviewBody) return;
    clearNode(wizPreviewBody);
    var recs = parseSampleRecords();
    var okCount = 0;
    for (var i = 0; i < recs.length; i += 1) {
      var rec = recs[i];
      if (rec.value) okCount += 1;
      var tr = document.createElement('tr');
      tr.className = 'border-b border-border';
      var tdIdx = document.createElement('td');
      tdIdx.className = 'px-2 py-1.5 text-faint';
      tdIdx.textContent = String(i + 1);
      var tdVal = document.createElement('td');
      tdVal.className = rec.value ? 'px-2 py-1.5 text-primary' : 'px-2 py-1.5 text-destructive';
      tdVal.textContent = rec.value ? rec.kind + ':' + rec.value : 'missing';
      var tdRaw = document.createElement('td');
      tdRaw.className = 'max-w-[200px] truncate px-2 py-1.5 text-[11px] text-faint';
      tdRaw.textContent = typeof rec.raw === 'string' ? rec.raw : JSON.stringify(rec.raw);
      tr.appendChild(tdIdx);
      tr.appendChild(tdVal);
      tr.appendChild(tdRaw);
      wizPreviewBody.appendChild(tr);
    }
    if (wizPreviewCount) wizPreviewCount.textContent = String(okCount) + ' / ' + String(recs.length) + ' extracted';
  }

  function toYamlPreview(def) {
    var lines = [];
    lines.push('apiVersion: ' + String(def.apiVersion || 'dockwatch.splicedock/v1'));
    lines.push('id: ' + String(def.id || ''));
    lines.push('title: ' + JSON.stringify(String(def.title || '')));
    lines.push('fetch:');
    lines.push('  url: ' + String((def.fetch && def.fetch.url) || ''));
    if (def.fetch && def.fetch.secretRef) {
      lines.push('  secretRef: ' + String(def.fetch.secretRef));
      if (def.fetch.secretHeader) lines.push('  secretHeader: ' + String(def.fetch.secretHeader));
    }
    if (def.fetch) {
      lines.push('  intervalMs: ' + String(def.fetch.intervalMs || 3600000));
      lines.push('  maxAgeMs: ' + String(def.fetch.maxAgeMs || 86400000));
      lines.push('  timeoutMs: ' + String(def.fetch.timeoutMs || 15000));
      lines.push('  maxBytes: ' + String(def.fetch.maxBytes || 5242880));
    }
    lines.push('parser:');
    if (def.parser) {
      lines.push('  type: ' + String(def.parser.type || 'json'));
      if (def.parser.path) lines.push('  path: ' + JSON.stringify(String(def.parser.path)));
      if (def.parser.delimiter) lines.push('  delimiter: ' + JSON.stringify(String(def.parser.delimiter)));
    }
    lines.push('mapping:');
    if (def.mapping) {
      lines.push('  kind: ' + String(def.mapping.kind || 'host'));
      lines.push('  value: ' + JSON.stringify(String(def.mapping.value || '$')));
      lines.push('  transform: ' + String(def.mapping.transform || 'none'));
      if (def.mapping.externalId) lines.push('  externalId: ' + JSON.stringify(String(def.mapping.externalId)));
    }
    lines.push('defaultLabel: ' + String(def.defaultLabel || 'suspicious'));
    if (def.classify && def.classify.source) {
      lines.push('classify:');
      lines.push('  language: ts');
      lines.push('  source: |');
      var cl = String(def.classify.source).split('\\n');
      for (var i = 0; i < cl.length; i += 1) lines.push('    ' + cl[i]);
    }
    return lines.join('\\n');
  }

  function buildDefFromWizard() {
    var pType = wizParser ? wizParser.value : 'json';
    var parserObj = { type: pType };
    if (pType === 'json') parserObj.path = (wizPath && wizPath.value.trim()) || '$';
    if (pType === 'csv') parserObj.delimiter = ',';

    var fetchObj = {
      url: wizUrl ? wizUrl.value.trim() : '',
      secretHeader: (wizSecretHdr && wizSecretHdr.value.trim()) || 'Authorization',
      intervalMs: Math.max(1, Number((wizInterval && wizInterval.value) || 60)) * 60000,
      maxAgeMs: Math.max(1, Number((wizMaxAge && wizMaxAge.value) || 24)) * 3600000,
      timeoutMs: 15000,
      maxBytes: 5242880
    };
    if (wizSecretRef && wizSecretRef.value.trim()) {
      fetchObj.secretRef = wizSecretRef.value.trim();
    }

    var def = {
      apiVersion: 'dockwatch.splicedock/v1',
      id: wizId ? wizId.value.trim().toLowerCase() : '',
      title: wizTitle ? wizTitle.value.trim() : '',
      fetch: fetchObj,
      parser: parserObj,
      mapping: {
        kind: wizKind ? wizKind.value : 'host',
        value: (wizValue && wizValue.value.trim()) || '$',
        transform: wizTransform ? wizTransform.value : 'lowercase'
      },
      defaultLabel: wizDefaultLabel ? wizDefaultLabel.value : 'suspicious'
    };
    if (wizClassifyOn && wizClassifyOn.checked && wizClassify && wizClassify.value.trim()) {
      def.classify = { language: 'ts', source: wizClassify.value };
    }
    return def;
  }

  function syncFromWizard() {
    if (wizPathWrap && wizParser) {
      if (wizParser.value === 'json') wizPathWrap.classList.remove('hidden');
      else wizPathWrap.classList.add('hidden');
    }
    renderSsrfStatus();
    renderSamplePreview();
    var def = buildDefFromWizard();
    editor.value = JSON.stringify(def, null, 2);
    if (wizYaml) wizYaml.textContent = toYamlPreview(def);
  }

  function populateWizardFromDef(def) {
    if (!def || typeof def !== 'object') return;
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
    if (wizClassifyOn) wizClassifyOn.checked = Boolean(def.classify && def.classify.source);
    if (wizClassify) wizClassify.value = (def.classify && def.classify.source) || '';
    if (wizPathWrap && wizParser) {
      if (wizParser.value === 'json') wizPathWrap.classList.remove('hidden');
      else wizPathWrap.classList.add('hidden');
    }
    renderSsrfStatus();
    renderSamplePreview();
    if (wizYaml) wizYaml.textContent = toYamlPreview(def);
  }

  // Stepper navigation
  var curStep = 0;
  var STEP_ACTIVE = 'flex w-full items-center justify-between border border-primary bg-primary px-2.5 py-2 text-left font-mono text-[11px] font-bold uppercase text-primary-foreground transition-colors';
  var STEP_IDLE = 'flex w-full items-center justify-between border border-border bg-background px-2.5 py-2 text-left font-mono text-[11px] uppercase text-muted-foreground hover:bg-secondary transition-colors';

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

  var jumpBtn = document.getElementById('dw-wizard-jump');
  if (jumpBtn) jumpBtn.addEventListener('click', function () {
    setStep(0);
    var wizRoot = document.getElementById('dw-source-wizard');
    if (wizRoot && wizRoot.scrollIntoView) wizRoot.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // Preset cards
  document.querySelectorAll('[data-dw-preset]').forEach(function (el) {
    el.addEventListener('click', function () {
      var key = el.getAttribute('data-dw-preset');
      var preset = key && PRESETS[key];
      if (!preset) return;
      stopRefresh();
      document.querySelectorAll('[data-dw-preset]').forEach(function (c) {
        c.className = c === el
          ? 'flex flex-col justify-between border border-primary bg-accent/40 p-2.5 text-left transition-colors'
          : 'flex flex-col justify-between border border-border bg-background p-2.5 text-left transition-colors hover:bg-secondary';
      });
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

  var wizInputs = [wizId, wizTitle, wizUrl, wizSecretRef, wizSecretHdr, wizInterval, wizMaxAge, wizParser, wizPath, wizKind, wizValue, wizTransform, wizDefaultLabel, wizClassifyOn, wizClassify];
  for (var wi = 0; wi < wizInputs.length; wi += 1) {
    if (!wizInputs[wi]) continue;
    wizInputs[wi].addEventListener('input', function () { stopRefresh(); syncFromWizard(); });
    wizInputs[wi].addEventListener('change', function () { stopRefresh(); syncFromWizard(); });
  }
  if (wizSample) wizSample.addEventListener('input', function () { stopRefresh(); renderSamplePreview(); });

  // Sample TS classifier preview
  var runSampleBtn = document.getElementById('dw-wiz-run-sample');
  if (runSampleBtn) runSampleBtn.addEventListener('click', function () {
    if (!wizClassifyOut) return;
    clearNode(wizClassifyOut);
    var recs = parseSampleRecords();
    var validLabels = { ignore: 1, informational: 1, suspicious: 1, malicious: 1, unknown: 1 };
    var fn = null;
    if (wizClassifyOn && wizClassifyOn.checked && wizClassify && wizClassify.value.trim()) {
      var src = wizClassify.value.replace(/\\bexport\\s+/g, '');
      if (/\\b(import\\s+|require\\s*\\()/.test(src)) {
        wizClassifyOut.textContent = 'Sandbox error: imports and require() are forbidden.';
        return;
      }
      try {
        var factory = new Function('fetch', 'window', 'document', 'globalThis', 'self', 'XMLHttpRequest', 'WebSocket', '"use strict";\\n' + src + '\\nreturn typeof classify === "function" ? classify : null;');
        fn = factory(undefined, undefined, undefined, undefined, undefined, undefined, undefined);
      } catch (err) {
        wizClassifyOut.textContent = 'Compile error: ' + String(err && err.message ? err.message : err);
        return;
      }
    }
    var counts = { malicious: 0, suspicious: 0, informational: 0, ignore: 0, unknown: 0 };
    var defLbl = wizDefaultLabel ? wizDefaultLabel.value : 'suspicious';
    for (var i = 0; i < recs.length; i += 1) {
      var label = defLbl;
      var errText = '';
      if (fn) {
        try {
          var ret = fn(recs[i].raw);
          if (typeof ret === 'string' && validLabels[ret]) label = ret;
          else { label = 'unknown'; errText = ' (invalid label)'; }
        } catch (ex) {
          label = 'unknown';
          errText = ' (threw)';
        }
      }
      counts[label] = (counts[label] || 0) + 1;
      var line = document.createElement('div');
      line.className = 'flex items-center justify-between gap-2 border-b border-border py-1 last:border-b-0';
      var left = document.createElement('span');
      left.textContent = (recs[i].value || '(missing)') + errText;
      var right = document.createElement('span');
      right.className = label === 'malicious' ? 'uppercase text-destructive' : label === 'suspicious' ? 'uppercase text-warning' : label === 'informational' ? 'uppercase text-info' : 'uppercase text-faint';
      right.textContent = label;
      line.appendChild(left);
      line.appendChild(right);
      wizClassifyOut.appendChild(line);
    }
    if (wizClassifySummary) {
      wizClassifySummary.textContent = 'malicious ' + counts.malicious + ' · suspicious ' + counts.suspicious + ' · info ' + counts.informational + ' · dropped ' + (counts.ignore + counts.unknown);
    }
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

  // Initialize wizard from starter template in editor if present, else urlhaus preset
  var initialParsed = parse();
  if (initialParsed.ok && initialParsed.value && typeof initialParsed.value === 'object') {
    if (wizSample) wizSample.value = PRESETS.urlhaus.sample;
    populateWizardFromDef(initialParsed.value);
  } else {
    if (wizSample) wizSample.value = PRESETS.urlhaus.sample;
    populateWizardFromDef(PRESETS.urlhaus.def);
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
          populateWizardFromDef(j.definition);
          setStep(3);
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
