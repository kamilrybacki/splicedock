import { getQuickJS, type QuickJSContext } from 'quickjs-emscripten';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProcessorSandbox } from '../../../src/services/dockwatch-sources/adapters/sandbox.js';
import { transpileProcessor } from '../../../src/services/dockwatch-sources/adapters/transpile.js';
import { SANDBOX_ADDITIONS, SANDBOX_BUILTINS, SANDBOX_MISSING } from '../../../src/services/dockwatch-sources/sandbox-catalog.js';
import { SANDBOX_PRELUDE } from '../../../src/services/dockwatch-sources/sandbox-prelude.js';

const PROPS = ['href', 'origin', 'protocol', 'username', 'password', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'] as const;

const CORPUS: ReadonlyArray<readonly [string, string?]> = [
  ['https://Example.COM:443/a/b/../c?x=1&y=2#frag'],
  ['http://example.com'],
  ['HTTP://user:pa ss@Host.com:8080/p a/t?q=a b#h h'],
  ['https://example.com/./a/./b/'],
  ['https://example.com/a/b/..'],
  ['http:\\\\example.com\\path'],
  ['  https://example.com/x  '],
  ['https://ex\tample.com/\n'],
  ['ftp://ftp.example.com:21/file'],
  ['wss://a.b:443/'],
  ['ws://a.b:81/'],
  ['mailto:foo@bar.com'],
  ['data:text/plain,hello world'],
  ['foo://bar/baz?q#f'],
  ['foo:/abs/path'],
  ['https://[::1]:8080/x'],
  ['https://example.com/?'],
  ['https://example.com/#'],
  ['https://example.com/ü'],
  ['https://e.com/?q=ü&a=\'"'],
  ['file:///etc/passwd'],
  ['hxxp://evil.example/p'],
  ['https://a.com:0/'],
  ['https://a.com:65535'],
  ['https://user@a.com/'],
  ['https://192.168.0.1/x'],
  ['https://a.com/%7Efoo'],
  ['../c?z', 'https://a.com/x/y/z'],
  ['/root', 'https://a.com/x/y'],
  ['?q=2', 'https://a.com/x?q=1#h'],
  ['#h2', 'https://a.com/x?q=1#h'],
  ['//other.com/p', 'https://a.com/x'],
  ['', 'https://a.com/x?q#h'],
  ['b', 'https://a.com/x/'],
];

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

beforeAll(async () => {
  vm = (await getQuickJS()).newContext();
  const loaded = vm.evalCode(SANDBOX_PRELUDE);
  if (loaded.error !== undefined) throw new Error('prelude failed');
  loaded.value.dispose();
});

afterAll(() => vm.dispose());

describe('sandbox prelude URL', () => {
  it.each(CORPUS)('matches Node URL for %j (base %j)', (input, base) => {
    const args = base === undefined ? JSON.stringify(input) : `${JSON.stringify(input)}, ${JSON.stringify(base)}`;
    const got = run(`(function () { var u = new URL(${args}); return ${JSON.stringify(PROPS)}.map(function (p) { return u[p]; }); })()`);
    const u = base === undefined ? new URL(String(input)) : new URL(String(input), base);
    expect(got).toEqual(PROPS.map(p => u[p]));
  });

  it.each(['', 'not a url', 'https://', 'https://a.com:99999/', 'https://a b.com/', 'https://a.com:x/', '/rel', 'http://ü.example/'])(
    'throws TypeError for %j',
    input => {
      expect(run(`(function () { try { new URL(${JSON.stringify(input)}); return 'ok'; } catch (e) { return e instanceof TypeError; } })()`)).toBe(true);
    },
  );

  it('has URL.canParse, toString and toJSON', () => {
    expect(run(`[URL.canParse('https://a.com'), URL.canParse('nope'), String(new URL('https://a.com')), JSON.stringify({ u: new URL('https://a.com/x') })]`))
      .toEqual([true, false, 'https://a.com/', '{"u":"https://a.com/x"}']);
  });

  it('keeps URL properties read-only', () => {
    expect(run(`(function () { var u = new URL('https://a.com/'); try { u.hostname = 'b.com'; } catch (e) {} return u.hostname; })()`)).toBe('a.com');
  });

  it('matches Node URLSearchParams', () => {
    const got = run(`(function () {
      var p = new URLSearchParams('?a=1&b=x+y&a=2&c=%20z');
      p.set('a', '9'); p.append('d', 'é &'); p.delete('c');
      var seen = []; p.forEach(function (v, k) { seen.push(k + '=' + v); });
      return [p.toString(), p.getAll('a'), p.get('b'), p.has('c'), p.size, Array.from(p.keys()), seen,
        new URL('https://a.com/?q=1&q=2').searchParams.getAll('q'), new URLSearchParams({ x: '1' }).toString()];
    })()`);
    const p = new URLSearchParams('?a=1&b=x+y&a=2&c=%20z');
    p.set('a', '9');
    p.append('d', 'é &');
    p.delete('c');
    const seen: string[] = [];
    p.forEach((v, k) => seen.push(`${k}=${v}`));
    expect(got).toEqual([p.toString(), p.getAll('a'), p.get('b'), p.has('c'), p.size, [...p.keys()], seen, ['1', '2'], 'x=1']);
  });
});

describe('sandbox globals (anti-drift)', () => {
  it('a bare QuickJS context has exactly the documented built-ins', async () => {
    const bare = (await getQuickJS()).newContext();
    try {
      const result = bare.unwrapResult(bare.evalCode('Object.getOwnPropertyNames(globalThis).sort()'));
      const names = bare.dump(result) as string[];
      result.dispose();
      expect(names).toEqual([...SANDBOX_BUILTINS].sort());
    } finally {
      bare.dispose();
    }
  });

  it('the prelude adds exactly the documented additions and none of the missing globals', () => {
    const names = run('Object.getOwnPropertyNames(globalThis)') as string[];
    expect(names.filter(n => !SANDBOX_BUILTINS.includes(n)).sort()).toEqual([...SANDBOX_ADDITIONS].sort());
    for (const missing of SANDBOX_MISSING) expect(names).not.toContain(missing);
  });
});

async function processorFor(source: string) {
  const transpiled = transpileProcessor(source);
  if (!transpiled.ok) throw new Error(transpiled.error);
  return createProcessorSandbox(transpiled.js);
}

describe('URL in a processor sandbox', () => {
  it('lets process(row) extract a host with new URL()', async () => {
    const sandbox = await processorFor(
      "function process(row: { url: string }) { return [{ kind: 'host', value: new URL(row.url).hostname, label: 'malicious' }]; }",
    );
    try {
      expect(sandbox.process({ url: 'https://Evil.Example:8443/payload?x=1' })).toEqual([
        { kind: 'host', value: 'evil.example', label: 'malicious' },
      ]);
      expect(sandbox.inspect({ url: 'not a url' }).outcome).toBe('threw');
      // The rebuild after a throw loads the prelude again.
      expect(sandbox.process({ url: 'http://again.example/' })).toEqual([{ kind: 'host', value: 'again.example', label: 'malicious' }]);
    } finally {
      sandbox.dispose();
    }
  });

  it('lets a processor catch an invalid URL', async () => {
    const sandbox = await processorFor(
      "function process(row: { url: string }) { try { return [{ kind: 'host', value: new URL(row.url).hostname }]; } catch { return []; } }",
    );
    try {
      expect(sandbox.inspect({ url: '::::' }).outcome).toBe('ok');
      expect(sandbox.process({ url: '::::' })).toEqual([]);
    } finally {
      sandbox.dispose();
    }
  });

  it('still loads a processor that declares its own URL', async () => {
    const sandbox = await processorFor(
      "class URL { hostname = 'mine.example'; } function process() { return [{ kind: 'host', value: new URL().hostname }]; }",
    );
    try {
      expect(sandbox.process({})).toEqual([{ kind: 'host', value: 'mine.example', label: 'unknown' }]);
    } finally {
      sandbox.dispose();
    }
  });
});
