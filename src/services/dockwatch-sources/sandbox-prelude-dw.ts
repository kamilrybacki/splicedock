// `dw`: small helpers for Dockwatch processors (ADR 0018), evaluated after the URL prelude
// (`dw.host` uses the sandbox `URL`). They cover the boilerplate processors repeat: type
// guards on untrusted fields, defanged indicators, URL/email → host, `ecosystem:name@ver`.
//
// The results agree with the gateway's own normalizers in map.ts: a string `dw.host` returns
// passes `normalizeHost` unchanged, and so does a `dw.pkg` result through `normalizePackage`.
// tests/unit/dockwatch-sources/sandbox-prelude-dw.test.ts checks that, and `dw.isIP` against
// `node:net`. No helper throws on bad input: each returns null (or '' / [] / 0).
//
// `dw` is frozen, but set as a writable, configurable globalThis property, so a processor
// that declares its own `dw` still loads.

export const PRELUDE_DW = String.raw`(function () {
  var HOST_RE = /^[a-z0-9_.-]+$/;
  var V4SEG = '(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])';
  var V4 = '(?:' + V4SEG + '\\.){3}' + V4SEG;
  var V6SEG = '(?:[0-9a-fA-F]{1,4})';
  var IPV4_RE = new RegExp('^' + V4 + '$');
  var IPV6_RE = new RegExp('^(?:' +
    '(?:' + V6SEG + ':){7}(?:' + V6SEG + '|:)|' +
    '(?:' + V6SEG + ':){6}(?:' + V4 + '|:' + V6SEG + '|:)|' +
    '(?:' + V6SEG + ':){5}(?::' + V4 + '|(?::' + V6SEG + '){1,2}|:)|' +
    '(?:' + V6SEG + ':){4}(?:(?::' + V6SEG + '){0,1}:' + V4 + '|(?::' + V6SEG + '){1,3}|:)|' +
    '(?:' + V6SEG + ':){3}(?:(?::' + V6SEG + '){0,2}:' + V4 + '|(?::' + V6SEG + '){1,4}|:)|' +
    '(?:' + V6SEG + ':){2}(?:(?::' + V6SEG + '){0,3}:' + V4 + '|(?::' + V6SEG + '){1,5}|:)|' +
    '(?:' + V6SEG + ':){1}(?:(?::' + V6SEG + '){0,4}:' + V4 + '|(?::' + V6SEG + '){1,6}|:)|' +
    '(?::(?:(?::' + V6SEG + '){0,5}:' + V4 + '|(?::' + V6SEG + '){1,7}|:))' +
    ')(?:%[0-9a-zA-Z-.:]{1,})?$');

  // A trimmed non-empty string, a finite number as a string, otherwise null.
  function str(x) {
    if (typeof x === 'string') { var t = x.trim(); return t === '' ? null : t; }
    if (typeof x === 'number' && isFinite(x)) return String(x);
    return null;
  }

  // An array as is, null/undefined as [], anything else as a one-item array.
  function list(x) {
    if (Array.isArray(x)) return x;
    return x === null || x === undefined ? [] : [x];
  }

  // Undoes the usual indicator defanging: hxxp(s), [.] (.) {.} [dot], [:] [://], [@] [at], \.
  function refang(s) {
    if (typeof s !== 'string') return '';
    return s
      .replace(/\bhxxp(s?)(?=[:\[])/gi, 'http$1')
      .replace(/\[\s*:\/\/\s*\]/g, '://')
      .replace(/\[\s*:\s*\]/g, ':')
      .replace(/\[\s*(?:\.|dot)\s*\]|\(\s*(?:\.|dot)\s*\)|\{\s*(?:\.|dot)\s*\}/gi, '.')
      .replace(/\[\s*(?:@|at)\s*\]|\(\s*(?:@|at)\s*\)/gi, '@')
      .replace(/\\\./g, '.');
  }

  // 4 for IPv4, 6 for IPv6, 0 otherwise, like node:net isIP.
  function isIP(x) {
    if (typeof x !== 'string') return 0;
    if (IPV4_RE.test(x)) return 4;
    if (IPV6_RE.test(x)) return 6;
    return 0;
  }

  function hostOk(h) {
    var t = h.toLowerCase().replace(/\.+$/, '');
    return t !== '' && HOST_RE.test(t) && t.indexOf('.') >= 0 ? t : null;
  }

  // The host of a URL, an email address or a bare host (defanged or not), lowercased,
  // or null. IPv6 and non-ASCII hosts give null, as the gateway's host indicator does.
  function host(x) {
    var s = str(refang(typeof x === 'string' ? x : ''));
    if (s === null || /\s/.test(s)) return null;
    var candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : 'http://' + s;
    var parsed;
    try { parsed = new URL(candidate); } catch (e) { return null; }
    var h = hostOk(parsed.hostname);
    if (h === null) return null;
    // A host whose last label is a number is an IPv4 address to the WHATWG parser, which
    // rewrites shorthand like 127.1; the shim does not, so only plain dotted IPv4 is kept.
    if (/^(?:[0-9]+|0x[0-9a-f]*)$/.test(h.slice(h.lastIndexOf('.') + 1)) && isIP(h) !== 4) return null;
    try { parsed = new URL('http://' + h + '/'); } catch (e) { return null; }
    return parsed.hostname === h ? h : null;
  }

  // 'ecosystem:name' or 'ecosystem:name@version', ecosystem lowercased, or null.
  function pkg(ecosystem, name, version) {
    // A missing or empty version gives 'ecosystem:name'.
    var eco = str(ecosystem), n = str(name), v = str(version);
    if (eco === null || n === null || eco.indexOf(':') >= 0) return null;
    var rest = v === null ? n : n + '@' + v;
    if (/\s/.test(eco) || /\s/.test(rest)) return null;
    var at = rest.lastIndexOf('@');
    if (at > 0 && (rest.slice(0, at) === '' || rest.slice(at + 1) === '')) return null;
    return eco.toLowerCase() + ':' + rest;
  }

  var dw = Object.freeze({ str: str, list: list, refang: refang, isIP: isIP, host: host, pkg: pkg });
  Object.defineProperty(globalThis, 'dw', { value: dw, writable: true, configurable: true });
})();`;
