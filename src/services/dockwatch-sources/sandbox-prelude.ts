// A pure-JS `URL` / `URLSearchParams` for the QuickJS processor sandbox (ADR 0018).
// QuickJS implements ECMAScript only; `URL` is a WHATWG API, so without this a processor's
// `new URL(row.url)` throws ReferenceError on every row. The shim runs inside the sandbox
// (no host callback): it stays within the memory and time limits and sees no host state.
//
// Scope, kept small because the prelude is evaluated again on every sandbox rebuild:
// - absolute URLs and `new URL(relative, base)`; scheme and host are lowercased, default
//   ports dropped, `.`/`..` path segments resolved, `\` read as `/` for http(s)/ws(s)/ftp/file;
// - properties are read-only (no setters); `searchParams` is a copy;
// - non-ASCII hosts and `%` in a host throw TypeError (no punycode in the sandbox).
// Invalid input throws TypeError, as the real URL does. The result for ASCII input matches
// Node's URL; tests/unit/dockwatch-sources/sandbox-prelude.test.ts checks that.
//
// The script is an IIFE that only sets globalThis properties (writable, configurable), so a
// processor that declares its own `URL` still loads.

export const SANDBOX_PRELUDE = String.raw`(function () {
  var SPECIAL = { 'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443', 'ftp:': '21', 'file:': '' };
  var SCHEME = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
  var BAD_HOST = /[\x00-\x20#%\/:<>?@[\\\]^|]/;

  function fail(what) { throw new TypeError('Invalid URL: ' + what); }

  function pct(ch) {
    var c = ch.charCodeAt(0);
    return c < 0x80 ? '%' + (c < 16 ? '0' : '') + c.toString(16).toUpperCase() : encodeURIComponent(ch);
  }

  // Percent-encodes C0 controls, non-ASCII and the characters in extra (space included unless
  // keepSpace), as the WHATWG percent-encode sets do.
  function enc(text, extra, keepSpace) {
    var out = '';
    for (var ch of text) {
      var c = ch.codePointAt(0);
      var low = keepSpace ? c < 0x20 : c < 0x21;
      out += low || c > 0x7e || extra.indexOf(ch) >= 0 ? pct(ch) : ch;
    }
    return out;
  }

  function dec(text) {
    try { return decodeURIComponent(text.replace(/\+/g, ' ')); } catch (e) { return text; }
  }

  function formEnc(text) {
    return encodeURIComponent(text).replace(/%20/g, '+').replace(/[!'()~]/g, function (c) {
      return '%' + c.charCodeAt(0).toString(16).toUpperCase();
    });
  }

  function URLSearchParams(init) {
    if (!(this instanceof URLSearchParams)) throw new TypeError('URLSearchParams requires new');
    var list = [];
    if (typeof init === 'string') {
      var text = init.charAt(0) === '?' ? init.slice(1) : init;
      text.split('&').forEach(function (part) {
        if (part === '') return;
        var eq = part.indexOf('=');
        list.push(eq < 0 ? [dec(part), ''] : [dec(part.slice(0, eq)), dec(part.slice(eq + 1))]);
      });
    } else if (init && typeof init === 'object') {
      var pairs = Array.isArray(init) ? init : Object.keys(init).map(function (k) { return [k, init[k]]; });
      pairs.forEach(function (p) { list.push([String(p[0]), String(p[1])]); });
    }
    Object.defineProperty(this, '_list', { value: list });
  }
  URLSearchParams.prototype.get = function (name) {
    for (var i = 0; i < this._list.length; i++) if (this._list[i][0] === String(name)) return this._list[i][1];
    return null;
  };
  URLSearchParams.prototype.getAll = function (name) {
    return this._list.filter(function (p) { return p[0] === String(name); }).map(function (p) { return p[1]; });
  };
  URLSearchParams.prototype.has = function (name) { return this.get(name) !== null; };
  URLSearchParams.prototype.append = function (name, value) { this._list.push([String(name), String(value)]); };
  URLSearchParams.prototype.delete = function (name) {
    for (var i = this._list.length - 1; i >= 0; i--) if (this._list[i][0] === String(name)) this._list.splice(i, 1);
  };
  URLSearchParams.prototype.set = function (name, value) {
    var at = -1;
    for (var i = this._list.length - 1; i >= 0; i--) {
      if (this._list[i][0] !== String(name)) continue;
      if (at >= 0) this._list.splice(at, 1);
      at = i;
    }
    if (at < 0) this._list.push([String(name), String(value)]); else this._list[at][1] = String(value);
  };
  URLSearchParams.prototype.forEach = function (fn, self) {
    this._list.forEach(function (p) { fn.call(self, p[1], p[0], this); }, this);
  };
  URLSearchParams.prototype.entries = function () { return this._list.map(function (p) { return [p[0], p[1]]; })[Symbol.iterator](); };
  URLSearchParams.prototype.keys = function () { return this._list.map(function (p) { return p[0]; })[Symbol.iterator](); };
  URLSearchParams.prototype.values = function () { return this._list.map(function (p) { return p[1]; })[Symbol.iterator](); };
  URLSearchParams.prototype[Symbol.iterator] = URLSearchParams.prototype.entries;
  URLSearchParams.prototype.toString = function () {
    return this._list.map(function (p) { return formEnc(p[0]) + '=' + formEnc(p[1]); }).join('&');
  };
  Object.defineProperty(URLSearchParams.prototype, 'size', { get: function () { return this._list.length; } });

  function dotSegments(path) {
    var out = [];
    var parts = path.split('/');
    for (var i = 1; i < parts.length; i++) {
      var seg = parts[i];
      var last = i === parts.length - 1;
      if (seg === '.' || seg.toLowerCase() === '%2e') { if (last) out.push(''); }
      else if (seg === '..' || /^(\.|%2e)(\.|%2e)$/i.test(seg)) { out.pop(); if (last) out.push(''); }
      else out.push(seg);
    }
    return '/' + out.join('/');
  }

  function parseHost(raw, special) {
    var host = raw;
    var port = '';
    if (host.charAt(0) === '[') {
      var close = host.indexOf(']');
      if (close < 0 || !/^\[[0-9a-fA-F:.]+\]$/.test(host.slice(0, close + 1))) fail('IPv6 host');
      port = host.slice(close + 1);
      host = host.slice(0, close + 1).toLowerCase();
      if (port !== '' && port.charAt(0) !== ':') fail('host');
      port = port.slice(1);
    } else {
      var colon = host.lastIndexOf(':');
      if (colon >= 0) { port = host.slice(colon + 1); host = host.slice(0, colon); }
      if (/[^\x00-\x7f]/.test(host)) fail('non-ASCII hosts are not supported in the sandbox');
      if (BAD_HOST.test(host)) fail('host');
      host = host.toLowerCase();
    }
    if (port !== '') {
      if (!/^[0-9]+$/.test(port) || Number(port) > 65535) fail('port');
      port = String(Number(port));
    }
    if (special && host === '' && special !== 'file:') fail('empty host');
    return { host: host, port: port };
  }

  function split(rest) {
    var hash = '';
    var search = '';
    var h = rest.indexOf('#');
    if (h >= 0) { hash = rest.slice(h); rest = rest.slice(0, h); }
    var q = rest.indexOf('?');
    if (q >= 0) { search = rest.slice(q); rest = rest.slice(0, q); }
    return { path: rest, search: search, hash: hash };
  }

  function parseAbsolute(input) {
    var m = SCHEME.exec(input);
    if (!m) return null;
    var protocol = m[1].toLowerCase() + ':';
    var special = Object.prototype.hasOwnProperty.call(SPECIAL, protocol) ? protocol : '';
    var rest = input.slice(m[0].length);
    if (special) rest = rest.replace(/\\/g, '/');
    var u = { protocol: protocol, special: special, username: '', password: '', host: '', port: '', opaque: false };
    if (special || rest.slice(0, 2) === '//') {
      if (special && special !== 'file:') rest = rest.replace(/^\/*/, '');
      else rest = rest.slice(2);
      var end = rest.search(/[\/?#]/);
      var authority = end < 0 ? rest : rest.slice(0, end);
      rest = end < 0 ? '' : rest.slice(end);
      var at = authority.lastIndexOf('@');
      if (at >= 0) {
        var cred = authority.slice(0, at);
        authority = authority.slice(at + 1);
        var c = cred.indexOf(':');
        u.username = enc(c < 0 ? cred : cred.slice(0, c), ' "#<>?\x60{}/:;=@[\\]^|');
        u.password = c < 0 ? '' : enc(cred.slice(c + 1), ' "#<>?\x60{}/:;=@[\\]^|');
      }
      var hp = parseHost(authority, special);
      u.host = hp.host;
      u.port = hp.port === SPECIAL[protocol] ? '' : hp.port;
    } else {
      u.opaque = rest.charAt(0) !== '/';
    }
    var parts = split(rest);
    u.pathname = u.opaque ? enc(parts.path, '', true) : dotSegments(parts.path === '' && special ? '/' : enc(parts.path, ' "<>\x60{}'));
    if (!u.opaque && !special && parts.path === '') u.pathname = '';
    setQuery(u, parts);
    return u;
  }

  // query and fragment are kept without their '?'/'#', or null when absent: 'https://a/?'
  // has an empty query, so href keeps the '?' while search is ''.
  function setQuery(u, parts) {
    u.query = parts.search === '' ? null : enc(parts.search.slice(1), ' "#<>' + (u.special ? "'" : ''));
    u.fragment = parts.hash === '' ? null : enc(parts.hash.slice(1), ' "<>\x60');
  }

  function resolve(input, base) {
    var u = { protocol: base.protocol, special: base.special, username: base.username, password: base.password,
      host: base.host, port: base.port, opaque: false, pathname: base.pathname, query: base.query, fragment: null };
    if (base.special) input = input.replace(/\\/g, '/');
    if (input.slice(0, 2) === '//') return parseAbsolute(base.protocol + input);
    var parts = split(input);
    var hasQuery = input.indexOf('?') >= 0 && (input.indexOf('#') < 0 || input.indexOf('?') < input.indexOf('#'));
    if (parts.path !== '') {
      var path = parts.path.charAt(0) === '/' ? parts.path : base.pathname.slice(0, base.pathname.lastIndexOf('/') + 1) + parts.path;
      u.pathname = dotSegments(enc(path, ' "<>\x60{}'));
    }
    var query = u.query;
    setQuery(u, parts);
    if (!hasQuery && parts.path === '') u.query = query;
    return u;
  }

  function URL(input, base) {
    if (!(this instanceof URL)) throw new TypeError('URL requires new');
    var text = String(input).replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '').replace(/[\t\n\r]/g, '');
    var u = parseAbsolute(text);
    if (u === null) {
      if (base === undefined) fail('no scheme');
      var b = base instanceof URL ? base._u : new URL(base)._u;
      if (b.opaque) fail('base cannot be a base');
      u = resolve(text, b);
    }
    Object.defineProperty(this, '_u', { value: u });
  }
  function getter(name, fn) { Object.defineProperty(URL.prototype, name, { get: fn, enumerable: true }); }
  getter('protocol', function () { return this._u.protocol; });
  getter('username', function () { return this._u.username; });
  getter('password', function () { return this._u.password; });
  getter('hostname', function () { return this._u.host; });
  getter('port', function () { return this._u.port; });
  getter('host', function () { return this._u.host + (this._u.port ? ':' + this._u.port : ''); });
  getter('pathname', function () { return this._u.pathname; });
  getter('search', function () { return this._u.query ? '?' + this._u.query : ''; });
  getter('hash', function () { return this._u.fragment ? '#' + this._u.fragment : ''; });
  getter('searchParams', function () { return new URLSearchParams(this._u.query || ''); });
  getter('origin', function () {
    var u = this._u;
    return u.special && u.special !== 'file:' ? u.protocol + '//' + this.host : 'null';
  });
  getter('href', function () {
    var u = this._u;
    var auth = '';
    if (u.username || u.password) auth = u.username + (u.password ? ':' + u.password : '') + '@';
    var slashes = u.special || u.host !== '' || (!u.opaque && u.pathname.slice(0, 2) === '//') ? '//' : '';
    if (!u.special && u.host === '' && slashes && u.pathname.slice(0, 2) === '//') slashes = '/.';
    var hostPart = slashes === '//' ? auth + this.host : '';
    return u.protocol + (slashes === '/.' ? '' : slashes) + hostPart + (slashes === '/.' ? '/.' : '') + u.pathname +
      (u.query === null ? '' : '?' + u.query) + (u.fragment === null ? '' : '#' + u.fragment);
  });
  URL.prototype.toString = function () { return this.href; };
  URL.prototype.toJSON = function () { return this.href; };
  URL.canParse = function (input, base) {
    try { new URL(input, base); return true; } catch (e) { return false; }
  };

  Object.defineProperty(globalThis, 'URL', { value: URL, writable: true, configurable: true });
  Object.defineProperty(globalThis, 'URLSearchParams', { value: URLSearchParams, writable: true, configurable: true });
})();`;

/** Ambient declarations for the editor's TypeScript check, matching SANDBOX_PRELUDE. */
export const SANDBOX_DECLARATIONS = [
  '// Provided by the Dockwatch sandbox (a pure-JS shim; properties are read-only).',
  '/** URL parser. Invalid input throws TypeError; non-ASCII hosts are not supported. */',
  'declare class URL {',
  '  constructor(input: string, base?: string | URL);',
  '  static canParse(input: string, base?: string | URL): boolean;',
  '  readonly href: string;',
  '  readonly origin: string;',
  '  readonly protocol: string;',
  '  readonly username: string;',
  '  readonly password: string;',
  '  readonly host: string;',
  '  readonly hostname: string;',
  '  readonly port: string;',
  '  readonly pathname: string;',
  '  readonly search: string;',
  '  readonly hash: string;',
  '  /** A copy: changing it does not change the URL. */',
  '  readonly searchParams: URLSearchParams;',
  '  toString(): string;',
  '  toJSON(): string;',
  '}',
  'declare class URLSearchParams {',
  '  constructor(init?: string | Record<string, string> | ReadonlyArray<readonly [string, string]>);',
  '  readonly size: number;',
  '  get(name: string): string | null;',
  '  getAll(name: string): string[];',
  '  has(name: string): boolean;',
  '  append(name: string, value: string): void;',
  '  set(name: string, value: string): void;',
  '  delete(name: string): void;',
  '  forEach(fn: (value: string, key: string, parent: URLSearchParams) => void): void;',
  '  entries(): IterableIterator<[string, string]>;',
  '  keys(): IterableIterator<string>;',
  '  values(): IterableIterator<string>;',
  '  [Symbol.iterator](): IterableIterator<[string, string]>;',
  '  toString(): string;',
  '}',
  '',
].join('\n');
