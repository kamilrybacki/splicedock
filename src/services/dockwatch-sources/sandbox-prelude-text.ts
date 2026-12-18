// Web stand-ins for the QuickJS processor sandbox (ADR 0018): `console`, `atob` / `btoa`,
// `TextEncoder` / `TextDecoder`. QuickJS implements ECMAScript only, so a processor copied
// from browser or Node code would otherwise throw ReferenceError on these names.
//
// - `console` methods do nothing. Output is never passed to the host: processor input is
//   untrusted, and the sandbox has no channel to the gateway's logs.
// - `atob` / `btoa` follow the WHATWG forgiving-base64 rules; errors are fixed text with
//   name `InvalidCharacterError`, as the real ones carry.
// - `TextEncoder` / `TextDecoder` know UTF-8 only; `decode` replaces invalid sequences with
//   U+FFFD (or throws TypeError when `fatal`), as the WHATWG decoder does. No `stream`.
// Thrown messages never contain the input. Every name is set as a writable, configurable
// globalThis property, so a processor that declares its own still loads.

export const PRELUDE_TEXT = String.raw`(function () {
  function define(name, value) {
    Object.defineProperty(globalThis, name, { value: value, writable: true, configurable: true });
  }

  var noop = function () {};
  var consoleObj = {};
  ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'dirxml', 'table', 'group',
   'groupCollapsed', 'groupEnd', 'time', 'timeEnd', 'timeLog', 'count', 'countReset',
   'assert', 'clear'].forEach(function (m) { consoleObj[m] = noop; });
  define('console', Object.freeze(consoleObj));

  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  function invalid(message) {
    var e = new Error(message);
    e.name = 'InvalidCharacterError';
    return e;
  }

  function btoa(data) {
    if (arguments.length === 0) throw new TypeError('btoa: 1 argument required');
    var s = String(data);
    var out = '';
    for (var i = 0; i < s.length; i += 3) {
      var a = s.charCodeAt(i), b = s.charCodeAt(i + 1), c = s.charCodeAt(i + 2);
      if (a > 0xff || b > 0xff || c > 0xff) throw invalid('btoa: string contains characters outside Latin1');
      var n = i + 1 < s.length ? 1 : 0;
      var m = i + 2 < s.length ? 1 : 0;
      var x = (a << 16) | ((n ? b : 0) << 8) | (m ? c : 0);
      out += B64[(x >> 18) & 63] + B64[(x >> 12) & 63] + (n ? B64[(x >> 6) & 63] : '=') + (m ? B64[x & 63] : '=');
    }
    return out;
  }

  function atob(data) {
    if (arguments.length === 0) throw new TypeError('atob: 1 argument required');
    var s = String(data).replace(/[\t\n\f\r ]/g, '');
    if (s.length % 4 === 0) s = s.replace(/==?$/, '');
    if (s.length % 4 === 1 || /[^A-Za-z0-9+\/]/.test(s)) throw invalid('atob: the string is not valid base64');
    var out = '', buf = 0, bits = 0;
    for (var i = 0; i < s.length; i++) {
      buf = (buf << 6) | B64.indexOf(s[i]);
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out += String.fromCharCode((buf >> bits) & 0xff);
      }
    }
    return out;
  }

  define('btoa', btoa);
  define('atob', atob);

  function TextEncoder() {
    if (!(this instanceof TextEncoder)) throw new TypeError('TextEncoder must be called with new');
  }
  Object.defineProperty(TextEncoder.prototype, 'encoding', { get: function () { return 'utf-8'; } });
  TextEncoder.prototype.encode = function (input) {
    var s = input === undefined ? '' : String(input);
    var bytes = [];
    for (var ch of s) {
      var c = ch.codePointAt(0);
      if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return new Uint8Array(bytes);
  };

  var UTF8_LABELS = ['unicode-1-1-utf-8', 'unicode11utf8', 'unicode20utf8', 'utf-8', 'utf8', 'x-unicode20utf8'];

  function TextDecoder(label, options) {
    if (!(this instanceof TextDecoder)) throw new TypeError('TextDecoder must be called with new');
    var l = label === undefined ? 'utf-8' : String(label).replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '').toLowerCase();
    if (UTF8_LABELS.indexOf(l) < 0) throw new RangeError('TextDecoder: only utf-8 is supported in the sandbox');
    var o = options == null ? {} : options;
    Object.defineProperty(this, '_fatal', { value: !!o.fatal });
    Object.defineProperty(this, '_ignoreBOM', { value: !!o.ignoreBOM });
  }
  Object.defineProperty(TextDecoder.prototype, 'encoding', { get: function () { return 'utf-8'; } });
  Object.defineProperty(TextDecoder.prototype, 'fatal', { get: function () { return this._fatal; } });
  Object.defineProperty(TextDecoder.prototype, 'ignoreBOM', { get: function () { return this._ignoreBOM; } });

  function toBytes(input) {
    if (input === undefined) return new Uint8Array(0);
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    throw new TypeError('TextDecoder.decode: input must be an ArrayBuffer or a view of one');
  }

  TextDecoder.prototype.decode = function (input) {
    var bytes = toBytes(input);
    var fatal = this._fatal;
    var units = [], out = '';
    var cp = 0, needed = 0, seen = 0, lower = 0x80, upper = 0xbf;
    function emit(c) {
      if (c > 0xffff) { c -= 0x10000; units.push(0xd800 + (c >> 10), 0xdc00 + (c & 0x3ff)); }
      else units.push(c);
      if (units.length >= 4096) { out += String.fromCharCode.apply(null, units); units = []; }
    }
    function bad() {
      if (fatal) throw new TypeError('TextDecoder.decode: the data is not valid utf-8');
      emit(0xfffd);
    }
    for (var i = 0; i < bytes.length; i++) {
      var b = bytes[i];
      if (needed === 0) {
        if (b <= 0x7f) emit(b);
        else if (b >= 0xc2 && b <= 0xdf) { needed = 1; cp = b & 0x1f; }
        else if (b >= 0xe0 && b <= 0xef) {
          if (b === 0xe0) lower = 0xa0;
          if (b === 0xed) upper = 0x9f;
          needed = 2; cp = b & 0xf;
        } else if (b >= 0xf0 && b <= 0xf4) {
          if (b === 0xf0) lower = 0x90;
          if (b === 0xf4) upper = 0x8f;
          needed = 3; cp = b & 7;
        } else bad();
        continue;
      }
      if (b < lower || b > upper) {
        cp = needed = seen = 0; lower = 0x80; upper = 0xbf;
        bad();
        i--;
        continue;
      }
      lower = 0x80; upper = 0xbf;
      cp = (cp << 6) | (b & 0x3f);
      if (++seen === needed) { emit(cp); cp = needed = seen = 0; }
    }
    if (needed !== 0) bad();
    out += String.fromCharCode.apply(null, units);
    return !this._ignoreBOM && out.charCodeAt(0) === 0xfeff ? out.slice(1) : out;
  };

  define('TextEncoder', TextEncoder);
  define('TextDecoder', TextDecoder);
})();`;
