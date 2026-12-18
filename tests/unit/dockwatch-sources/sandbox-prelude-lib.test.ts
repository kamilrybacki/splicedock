import { isIP } from 'node:net';
import { getQuickJS, type QuickJSContext } from 'quickjs-emscripten';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProcessorSandbox } from '../../../src/services/dockwatch-sources/adapters/sandbox.js';
import { transpileProcessor } from '../../../src/services/dockwatch-sources/adapters/transpile.js';
import { normalizeHost, normalizePackage } from '../../../src/services/dockwatch-sources/map.js';
import { SANDBOX_HELPERS } from '../../../src/services/dockwatch-sources/sandbox-catalog.js';
import { SANDBOX_PRELUDE } from '../../../src/services/dockwatch-sources/sandbox-prelude.js';

let vm: QuickJSContext;

function run(code: string): unknown {
  const result = vm.evalCode(code);
  if (result.error !== undefined) {
    const error = vm.dump(result.error) as unknown;
    result.error.dispose();
    return { threw: error };
  }
  const value = vm.dump(result.value) as unknown;
  result.value.dispose();
  return value;
}

/** Calls `fn(...args)` in the sandbox; arguments go in as JSON. */
function call(fn: string, ...args: unknown[]): unknown {
  return run(`${fn}(${args.map(a => (a === undefined ? 'undefined' : JSON.stringify(a))).join(', ')})`);
}

/** UTF-16 code units of a string expression: vm.dump loses NUL and a leading U+FEFF. */
function units(expr: string): unknown {
  return run(`(${expr}).split('').map(function (c) { return c.charCodeAt(0); })`);
}

function nodeUnits(text: string): number[] {
  return text.split('').map(c => c.charCodeAt(0));
}

beforeAll(async () => {
  vm = (await getQuickJS()).newContext();
  vm.unwrapResult(vm.evalCode(SANDBOX_PRELUDE)).dispose();
});

afterAll(() => vm.dispose());

function nodeThrowName(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return (error as Error).name;
  }
}

describe('atob / btoa', () => {
  const ENCODE = ['', 'f', 'fo', 'foo', 'foob', 'fooba', 'foobar', '\u0000ÿ\u0080', 'Zażółć'.normalize('NFC').slice(0, 2), 'a\nb'];
  it.each(ENCODE)('btoa(%j) matches Node', input => {
    expect(call('btoa', input)).toEqual(btoa(input));
  });

  it('btoa throws InvalidCharacterError above U+00FF, with a fixed message', () => {
    expect(nodeThrowName(() => btoa('ż'))).toBe('InvalidCharacterError');
    const out = call('(function(s){ try { btoa(s); return null; } catch (e) { return [e.name, e.message]; } })', 'secret-ż') as string[];
    expect(out[0]).toBe('InvalidCharacterError');
    expect(out[1]).not.toContain('secret');
  });

  const DECODE = ['', 'Zg==', 'Zg', 'Zm8=', 'Zm9v', 'Zm9vYg', ' Zm 9v\nYmFy\t', 'Zh==', 'Zm9=', '////', '+/+/', 'AP+A'];
  it.each(DECODE)('atob(%j) matches Node', input => {
    expect(units(`atob(${JSON.stringify(input)})`)).toEqual(nodeUnits(atob(input)));
  });

  const BAD = ['Z', 'Zg=', 'Zg===', 'Z===', 'Zm9v=', 'Zm-v', 'Zm_v', '=Zm9', 'Zm=9', 'é'];
  it.each(BAD)('atob(%j) throws InvalidCharacterError as Node does', input => {
    expect(nodeThrowName(() => atob(input))).toBe('InvalidCharacterError');
    expect(call('(function(s){ try { atob(s); return null; } catch (e) { return e.name; } })', input)).toBe('InvalidCharacterError');
  });
});

describe('TextEncoder / TextDecoder', () => {
  const STRINGS = ['', 'abc', 'zażółć gęślą jaźń', '日本語', '😀 emoji', 'a\uD800b', '\uDC00', '\uD83D', 'x\u0000y'];
  it.each(STRINGS)('encode(%j) matches Node', input => {
    const bytes = run(`Array.from(new TextEncoder().encode(${JSON.stringify(input)}))`);
    expect(bytes).toEqual(Array.from(new TextEncoder().encode(input)));
  });

  const BYTES: number[][] = [
    [],
    [0x61, 0x62],
    [0xc5, 0xbc],
    [0xf0, 0x9f, 0x98, 0x80],
    [0xef, 0xbb, 0xbf, 0x61],
    [0xff],
    [0x80, 0x61],
    [0xc0, 0x80],
    [0xc3],
    [0xe0, 0x80, 0x80],
    [0xe0, 0xa0],
    [0xed, 0xa0, 0x80],
    [0xf0, 0x80, 0x80, 0x80],
    [0xf4, 0x90, 0x80, 0x80],
    [0xf0, 0x9f, 0x98],
    [0xf0, 0x9f, 0x61],
    [0xe2, 0x82, 0xac, 0xe2, 0x82],
    [0xf8, 0x88, 0x80, 0x80, 0x80],
  ];
  it.each(BYTES.map(b => [b]))('decode(%j) matches Node, with U+FFFD for invalid input', bytes => {
    expect(units(`new TextDecoder().decode(new Uint8Array(${JSON.stringify(bytes)}))`)).toEqual(
      nodeUnits(new TextDecoder().decode(new Uint8Array(bytes))),
    );
    expect(units(`new TextDecoder('utf-8', { ignoreBOM: true }).decode(new Uint8Array(${JSON.stringify(bytes)}).buffer)`)).toEqual(
      nodeUnits(new TextDecoder('utf-8', { ignoreBOM: true }).decode(new Uint8Array(bytes).buffer)),
    );
  });

  it('round-trips, decodes a subarray view and reports utf-8', () => {
    expect(run("new TextDecoder().decode(new TextEncoder().encode('zażółć 😀'))")).toBe('zażółć 😀');
    expect(run("new TextDecoder().decode(new TextEncoder().encode('abcdef').subarray(2, 4))")).toBe('cd');
    expect(run("[new TextEncoder().encoding, new TextDecoder(' UTF8 ').encoding]")).toEqual(['utf-8', 'utf-8']);
  });

  it('fatal throws TypeError; other labels throw RangeError', () => {
    expect(run("(function(){ try { new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array([0xff])); } catch (e) { return e.name; } })()")).toBe('TypeError');
    expect(run("(function(){ try { new TextDecoder('latin1'); } catch (e) { return e.name; } })()")).toBe('RangeError');
  });
});

describe('console', () => {
  it('accepts every common call and returns undefined', () => {
    expect(run("[console.log('x', 1), console.error(new Error('e')), console.table([]), console.assert(false)].every(v => v === undefined)")).toBe(true);
    expect(run('Object.isFrozen(console)')).toBe(true);
  });
});

describe('dw.refang', () => {
  it.each([
    ['hxxps://evil[.]example/p', 'https://evil.example/p'],
    ['hXXp[://]evil(.)example', 'http://evil.example'],
    ['evil{.}example', 'evil.example'],
    ['evil[dot]example', 'evil.example'],
    ['evil[ . ]example', 'evil.example'],
    ['evil\\.example', 'evil.example'],
    ['http[:]//a[.]b', 'http://a.b'],
    ['user[@]evil[.]example', 'user@evil.example'],
    ['user[at]evil(dot)example', 'user@evil.example'],
    ['hxxpd.example', 'hxxpd.example'],
    ['plain.example', 'plain.example'],
  ])('refang(%j) is %j', (input, expected) => {
    expect(call('dw.refang', input)).toBe(expected);
  });

  it('gives an empty string for non-strings', () => {
    for (const x of [null, undefined, 1, {}, []]) expect(call('dw.refang', x)).toBe('');
  });
});

describe('dw.isIP', () => {
  const IPS = [
    '1.2.3.4', '0.0.0.0', '255.255.255.255', '256.1.1.1', '01.2.3.4', '1.2.3', '1.2.3.4.5', ' 1.2.3.4', '1.2.3.4 ',
    '::', '::1', '1::', '2001:db8::1', '2001:0db8:0000:0000:0000:ff00:0042:8329', '::ffff:192.0.2.1', '1:2:3:4:5:6:7:8',
    '1:2:3:4:5:6:7:8:9', '1::2::3', 'fe80::1%eth0', 'g::1', '12345::1', ':1', '1:', '[::1]', 'example.com', '', 'localhost',
    '1:2:3:4:5:6:1.2.3.4', '::1.2.3.4', '1::1.2.3.4',
  ];
  it.each(IPS)('isIP(%j) matches node:net', input => {
    expect(call('dw.isIP', input)).toBe(isIP(input));
  });

  it('gives 0 for non-strings', () => {
    for (const x of [null, undefined, 1234, {}]) expect(call('dw.isIP', x)).toBe(0);
  });
});

describe('dw.host', () => {
  it.each([
    ['https://Evil.Example:8443/payload?x=1', 'evil.example'],
    ['hxxps://evil[.]example/p', 'evil.example'],
    ['evil.example', 'evil.example'],
    ['  EVIL.example.  ', 'evil.example'],
    ['evil.example:8080/path', 'evil.example'],
    ['bob@mail.evil.example', 'mail.evil.example'],
    ['mailto:bob@mail.evil.example', 'mail.evil.example'],
    ['https://user:pw@evil.example/', 'evil.example'],
    ['1.2.3.4', '1.2.3.4'],
    ['http://1.2.3.4:80/x', '1.2.3.4'],
    ['under_score.example', 'under_score.example'],
    ['https://[::1]/', null],
    ['https://zażółć.example/', null],
    ['localhost', null],
    ['', null],
    ['   ', null],
    ['not a host', null],
    ['file:///etc/passwd', null],
    ['https://', null],
  ])('host(%j) is %j', (input, expected) => {
    expect(call('dw.host', input)).toBe(expected);
  });

  it('gives null for non-strings', () => {
    for (const x of [null, undefined, 1, {}, ['a.b']]) expect(call('dw.host', x)).toBeNull();
  });

  const CORPUS = [
    'https://Example.COM:443/a', 'http://a.b.c/', 'a.b', 'A.B.', 'x.y:1', 'u@h.example', 'http://h.example#f', 'h.example?q',
    'http://1.2.3', 'http://0x7f.0.0.1/', '1.2.3', '127.1', 'http://a..b/', 'a-.example', '-a.example', 'http://%61.example/',
    'http://a.example\\path', 'ftp://files.example/', 'ws://a.example', 'hxxp://evil[.]example', 'evil(.)example/x',
  ];
  it.each(CORPUS)('host(%j) passes the gateway host check unchanged and agrees with url-host + normalizeHost', input => {
    const got = call('dw.host', input) as string | null;
    if (got !== null) expect(normalizeHost(got)).toBe(got);
    let viaGateway: string | null = null;
    for (const candidate of [input.trim(), `http://${input.trim()}`]) {
      try {
        const hostname = new URL(candidate).hostname;
        if (hostname !== '') {
          viaGateway = hostname;
          break;
        }
      } catch {
        // next shape
      }
    }
    const refanged = /hxxp|\[|\(/.test(input);
    if (!refanged && got !== null) expect(viaGateway === null ? null : normalizeHost(viaGateway)).toBe(got);
  });
});

describe('dw.pkg', () => {
  it.each([
    [['npm', 'left-pad', '1.3.0'], 'npm:left-pad@1.3.0'],
    [['PyPI', 'requests'], 'pypi:requests'],
    [[' npm ', ' @scope/pkg ', ' 2.0.0 '], 'npm:@scope/pkg@2.0.0'],
    [['npm', '@scope/pkg'], 'npm:@scope/pkg'],
    [['maven', 'org.x:lib', '1.0'], 'maven:org.x:lib@1.0'],
    [['npm', 'a', 1], 'npm:a@1'],
    [['npm', 'a', ''], 'npm:a'],
    [['npm', 'a', null], 'npm:a'],
    [['npm', 'a', {}], 'npm:a'],
    [['', 'a'], null],
    [['npm', ''], null],
    [['npm', 'a b'], null],
    [['n:pm', 'a'], null],
    [['npm', 'a@'], null],
    [[null, 'a'], null],
    [['npm', {}], null],
  ] as Array<[unknown[], string | null]>)('pkg(%j) is %j', (args, expected) => {
    const got = call('dw.pkg', ...args);
    expect(got).toBe(expected);
    if (typeof got === 'string') expect(normalizePackage(got)).toBe(got);
  });
});

describe('dw.str / dw.list', () => {
  it.each([
    ['  a  ', 'a'],
    ['', null],
    ['   ', null],
    [0, '0'],
    [1.5, '1.5'],
    [null, null],
    [undefined, null],
    [true, null],
    [{}, null],
    [['a'], null],
  ])('str(%j) is %j', (input, expected) => {
    expect(call('dw.str', input)).toBe(expected);
  });

  it('str rejects non-finite numbers', () => {
    expect(run('[dw.str(NaN), dw.str(Infinity)]')).toEqual([null, null]);
  });

  it.each([
    [[1, 2], [1, 2]],
    [[], []],
    [null, []],
    [undefined, []],
    ['a', ['a']],
    [0, [0]],
    [{ a: 1 }, [{ a: 1 }]],
  ])('list(%j) is %j', (input, expected) => {
    expect(call('dw.list', input)).toEqual(expected);
  });

  it('dw is frozen and the panel lists every helper', () => {
    expect(run('Object.isFrozen(dw)')).toBe(true);
    const names = run('Object.keys(dw).sort()') as string[];
    expect(SANDBOX_HELPERS.map(h => h.signature.replace(/^dw\.(\w+)\(.*$/, '$1')).sort()).toEqual(names);
  });
});

async function processorFor(source: string) {
  const transpiled = transpileProcessor(source);
  if (!transpiled.ok) throw new Error(transpiled.error);
  return createProcessorSandbox(transpiled.js);
}

describe('the library in a processor sandbox', () => {
  it('lets a processor use dw, atob and console', async () => {
    const sandbox = await processorFor(`function process(row: any) {
  console.log('row', row);
  const out = [];
  for (const u of dw.list(row.urls)) {
    const h = dw.host(u);
    if (h) out.push({ kind: 'host', value: h, label: 'malicious' });
  }
  const p = dw.pkg(row.eco, row.name, row.ver);
  if (p) out.push({ kind: 'package', value: p, label: 'malicious' });
  const decoded = dw.host(atob(row.b64 || ''));
  if (decoded) out.push({ kind: 'host', value: decoded, label: 'malicious' });
  return out;
}`);
    try {
      expect(
        sandbox.process({ urls: ['hxxps://evil[.]example/x', 'junk'], eco: 'NPM', name: 'bad', ver: '1.0.0', b64: btoa('b64.example') }),
      ).toEqual([
        { kind: 'host', value: 'evil.example', label: 'malicious' },
        { kind: 'package', value: 'npm:bad@1.0.0', label: 'malicious' },
        { kind: 'host', value: 'b64.example', label: 'malicious' },
      ]);
    } finally {
      sandbox.dispose();
    }
  });

  it.each([
    ['dw', "const dw = { host: () => 'mine.example' };"],
    ['console', "const console = { log: () => {} };"],
    ['atob', "function atob(s: string) { return s; }"],
    ['btoa', "function btoa(s: string) { return s; }"],
    ['TextEncoder', 'class TextEncoder {}'],
    ['TextDecoder', 'class TextDecoder {}'],
    ['URLSearchParams', 'class URLSearchParams {}'],
  ])('still loads a processor that declares its own %s', async (_name, decl) => {
    const sandbox = await processorFor(`${decl}\nfunction process() { return [{ kind: 'host', value: 'ok.example' }]; }`);
    try {
      expect(sandbox.process({})).toEqual([{ kind: 'host', value: 'ok.example', label: 'unknown' }]);
    } finally {
      sandbox.dispose();
    }
  });
});

describe('prelude budget', () => {
  it('loads in a fresh context well within the load limit and memory', async () => {
    const qjs = await getQuickJS();
    const ctx = qjs.newContext();
    try {
      const before = ctx.runtime.computeMemoryUsage();
      const beforeBytes = ctx.getNumber(ctx.getProp(before, 'memory_used_size'));
      before.dispose();
      const started = performance.now();
      ctx.unwrapResult(ctx.evalCode(SANDBOX_PRELUDE)).dispose();
      const elapsed = performance.now() - started;
      const after = ctx.runtime.computeMemoryUsage();
      const afterBytes = ctx.getNumber(ctx.getProp(after, 'memory_used_size'));
      after.dispose();
      expect(elapsed).toBeLessThan(250);
      expect(afterBytes - beforeBytes).toBeLessThan(512 * 1024);
    } finally {
      ctx.dispose();
    }
  });
});
