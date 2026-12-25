import { describe, expect, it } from 'vitest';
import { argsPolicySchema } from '../../../src/services/policy/args/schema.js';
import { compileArgsPolicy, evaluateArgsPolicy } from '../../../src/services/policy/args/evaluate.js';
import { canonicalJson, ArgsCanonicalError } from '../../../src/services/policy/args/canonical.js';
import { parsePath, resolvePath } from '../../../src/services/policy/args/path.js';
import { agentArgv, commandText, displayArgv, redactArgs, redactArgsPreview, showInvisible } from '../../../src/services/policy/args/preview.js';

const policy = (rules: unknown[]) => compileArgsPolicy(argsPolicySchema.parse({ rules }));
const run = (rules: unknown[], args: unknown, tool = 'pay__send') => evaluateArgsPolicy(policy(rules), tool, args);

describe('path parsing and resolution', () => {
  it('parses dotted keys and indexes', () => {
    expect(parsePath('a.b')).toEqual(['a', 'b']);
    expect(parsePath('items[0].price')).toEqual(['items', 0, 'price']);
    expect(parsePath('items.1.price')).toEqual(['items', '1', 'price']);
  });
  it('rejects bad paths', () => {
    for (const p of ['', '.a', 'a.', 'a..b', 'a[', 'a[x]', 'a[-1]', '[0]x']) expect(() => parsePath(p), p).toThrow();
  });
  it('resolves nested values and arrays', () => {
    const v = { a: { b: [{ c: 5 }] } };
    expect(resolvePath(v, parsePath('a.b[0].c'))).toEqual({ found: true, value: 5 });
    expect(resolvePath(v, parsePath('a.b.0.c'))).toEqual({ found: true, value: 5 });
    expect(resolvePath(v, parsePath('a.b[1].c')).found).toBe(false);
  });
  it('only reads own properties', () => {
    expect(resolvePath({}, parsePath('constructor')).found).toBe(false);
    expect(resolvePath({}, parsePath('__proto__')).found).toBe(false);
    expect(resolvePath([], parsePath('length')).found).toBe(false);
    expect(resolvePath('abc', parsePath('length')).found).toBe(false);
    expect(resolvePath(JSON.parse('{"__proto__":{"x":1}}'), parsePath('__proto__.x'))).toEqual({ found: true, value: 1 });
  });
});

describe('canonicalJson', () => {
  it('sorts keys at every depth', () => {
    expect(canonicalJson({ b: 1, a: { d: 1, c: [{ z: 1, y: 2 }] } })).toBe('{"a":{"c":[{"y":2,"z":1}],"d":1},"b":1}');
  });
  it('is independent of key order', () => {
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
  });
  it('keeps types distinct', () => {
    expect(canonicalJson({ a: '100' })).not.toBe(canonicalJson({ a: 100 }));
    expect(canonicalJson({ a: null })).not.toBe(canonicalJson({ a: 'null' }));
  });
  it('does not normalize unicode', () => {
    expect(canonicalJson({ a: 'é' })).not.toBe(canonicalJson({ a: 'é' }));
  });
  it('escapes lone surrogates distinctly', () => {
    expect(canonicalJson({ a: '\ud800' })).not.toBe(canonicalJson({ a: '�' }));
  });
  it('omits undefined object values like JSON does', () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
  });
  it('rejects non-finite numbers, bigint, functions', () => {
    for (const v of [NaN, Infinity, -Infinity, 1n, () => 1, Symbol('x')]) {
      expect(() => canonicalJson({ a: v })).toThrow(ArgsCanonicalError);
    }
  });
  it('rejects too deep and too large input', () => {
    let deep: unknown = 1;
    for (let i = 0; i < 100; i++) deep = { a: deep };
    expect(() => canonicalJson(deep)).toThrow(/too_deep/);
    expect(() => canonicalJson({ a: 'x'.repeat(70_000) })).toThrow(/too_large/);
  });
  it('rejects cycles', () => {
    const o: Record<string, unknown> = {};
    o['self'] = o;
    expect(() => canonicalJson(o)).toThrow(ArgsCanonicalError);
  });
});

describe('compile errors', () => {
  const bad = (rule: unknown) => argsPolicySchema.safeParse({ rules: [rule] });
  const msg = (rule: unknown) => {
    const r = bad(rule);
    return r.success ? '' : r.error.issues.map(i => i.message).join(' | ');
  };
  it('rejects an invalid regex', () => {
    expect(msg({ when: { path: 'a', regex: '(' }, action: 'deny' })).toMatch(/invalid regex/);
  });
  it('rejects the inline (?i) flag syntax', () => {
    expect(msg({ when: { path: 'a', regex: '(?i)password' }, action: 'deny' })).toMatch(/invalid regex/);
  });
  it('rejects g and y flags and unknown flags', () => {
    for (const flags of ['g', 'y', 'x', 'ii']) {
      expect(msg({ when: { path: 'a', regex: 'x', flags }, action: 'deny' })).toMatch(/flags/);
    }
  });
  it('rejects flags without regex', () => {
    expect(msg({ when: { path: 'a', equals: 1, flags: 'i' }, action: 'deny' })).toMatch(/flags/);
  });
  it('rejects a condition without an operator', () => {
    expect(msg({ when: { path: 'a' }, action: 'deny' })).toMatch(/operator/);
  });
  it('rejects a bad path', () => {
    expect(msg({ when: { path: 'a..b', exists: true }, action: 'deny' })).toMatch(/path/);
  });
  it('rejects unknown actions, unknown keys and empty rule lists', () => {
    expect(bad({ when: { path: 'a', exists: true }, action: 'allow' }).success).toBe(false);
    expect(bad({ when: { path: 'a', exists: true, bogus: 1 }, action: 'deny' }).success).toBe(false);
    expect(argsPolicySchema.safeParse({ rules: [] }).success).toBe(false);
  });
  it('rejects non-numeric comparison bounds', () => {
    expect(bad({ when: { path: 'a', gt: '5' }, action: 'deny' }).success).toBe(false);
    expect(bad({ when: { path: 'a', gt: Infinity }, action: 'deny' }).success).toBe(false);
  });
  it('rejects an oversized regex', () => {
    expect(bad({ when: { path: 'a', regex: 'a'.repeat(600) }, action: 'deny' }).success).toBe(false);
  });
});

describe('operators', () => {
  const approval = (when: unknown) => [{ when, action: 'approval' }];
  it('equals treats a scalar and its string form as the same', () => {
    expect(run(approval({ path: 'a', equals: 5 }), { a: 5 }).decision).toBe('approval');
    expect(run(approval({ path: 'a', equals: 5 }), { a: '5' }).decision).toBe('approval');
    expect(run(approval({ path: 'a', equals: 5 }), { a: '6' }).decision).toBe('allow');
    expect(run(approval({ path: 'a', equals: 'x' }), { a: 'x' }).decision).toBe('approval');
  });
  it('in matches a listed value', () => {
    const r = approval({ path: 'a', in: ['x', 2] });
    expect(run(r, { a: 2 }).decision).toBe('approval');
    expect(run(r, { a: 'y' }).decision).toBe('allow');
  });
  it('not_in matches an unlisted value and a missing path', () => {
    const r = approval({ path: 'to', not_in: ['me@example.com'] });
    expect(run(r, { to: 'me@example.com' }).decision).toBe('allow');
    expect(run(r, { to: 'evil@example.com' }).decision).toBe('approval');
    expect(run(r, {}).decision).toBe('approval');
  });
  it('not_in does not treat a case or unicode variant as listed', () => {
    const r = approval({ path: 'to', not_in: ['me@example.com'] });
    expect(run(r, { to: 'ME@example.com' }).decision).toBe('approval');
    expect(run(r, { to: 'me@example.com ' }).decision).toBe('approval');
  });
  it('regex matches strings', () => {
    const r = [{ when: { path: 'body', regex: 'password', flags: 'i' }, action: 'deny' }];
    expect(run(r, { body: 'my PassWord is' }).decision).toBe('deny');
    expect(run(r, { body: 'hello' }).decision).toBe('allow');
  });
  it('regex tests the canonical JSON of non-strings', () => {
    const r = [{ when: { path: 'body', regex: 'password' }, action: 'deny' }];
    expect(run(r, { body: { note: 'password' } }).decision).toBe('deny');
    expect(run(r, { body: ['password'] }).decision).toBe('deny');
  });
  it('regex on a missing path does not match', () => {
    expect(run([{ when: { path: 'body', regex: '.*' }, action: 'deny' }], {}).decision).toBe('allow');
  });
  it('gt gte lt lte compare numbers', () => {
    expect(run(approval({ path: 'n', gt: 100 }), { n: 100 }).decision).toBe('allow');
    expect(run(approval({ path: 'n', gt: 100 }), { n: 101 }).decision).toBe('approval');
    expect(run(approval({ path: 'n', gte: 100 }), { n: 100 }).decision).toBe('approval');
    expect(run(approval({ path: 'n', lt: 0 }), { n: -1 }).decision).toBe('approval');
    expect(run(approval({ path: 'n', lte: 0 }), { n: 1 }).decision).toBe('allow');
  });
  it('comparison on a present non-number fails closed', () => {
    for (const v of ['1000', '1e3', null, true, [1000], { v: 1 }, '']) {
      expect(run(approval({ path: 'n', gt: 100 }), { n: v }).decision, JSON.stringify(v)).toBe('approval');
    }
  });
  it('comparison on a missing path does not match', () => {
    expect(run(approval({ path: 'n', gt: 100 }), {}).decision).toBe('allow');
  });
  it('exists true and false', () => {
    expect(run(approval({ path: 'a', exists: true }), { a: null }).decision).toBe('approval');
    expect(run(approval({ path: 'a', exists: true }), {}).decision).toBe('allow');
    expect(run(approval({ path: 'a', exists: false }), {}).decision).toBe('approval');
    expect(run(approval({ path: 'a', exists: false }), { a: 1 }).decision).toBe('allow');
  });
  it('ANDs several operators in one condition', () => {
    const r = approval({ path: 'n', gt: 10, lt: 20 });
    expect(run(r, { n: 15 }).decision).toBe('approval');
    expect(run(r, { n: 25 }).decision).toBe('allow');
  });
  it('ANDs a list of conditions', () => {
    const r = approval([{ path: 'a', equals: 1 }, { path: 'b', equals: 2 }]);
    expect(run(r, { a: 1, b: 2 }).decision).toBe('approval');
    expect(run(r, { a: 1, b: 3 }).decision).toBe('allow');
  });
});

describe('rule ordering and scoping', () => {
  it('deny wins over approval whatever the order', () => {
    const a = { when: { path: 'n', gt: 1 }, action: 'approval' };
    const d = { when: { path: 'n', gt: 1 }, action: 'deny', name: 'no' };
    expect(run([a, d], { n: 5 })).toMatchObject({ decision: 'deny', rule: 'no' });
    expect(run([d, a], { n: 5 })).toMatchObject({ decision: 'deny', rule: 'no' });
  });
  it('reports the first matching rule of the winning action', () => {
    const r = [
      { when: { path: 'n', gt: 1 }, action: 'approval', name: 'first' },
      { when: { path: 'n', gt: 2 }, action: 'approval', name: 'second' },
    ];
    expect(run(r, { n: 5 })).toMatchObject({ decision: 'approval', rule: 'first' });
  });
  it('labels unnamed rules by index', () => {
    expect(run([{ when: { path: 'n', gt: 1 }, action: 'deny' }], { n: 5 })).toMatchObject({ rule: '#0' });
  });
  it('allows when nothing matches', () => {
    expect(run([{ when: { path: 'n', gt: 1 }, action: 'deny' }], { n: 0 })).toEqual({ decision: 'allow' });
  });
  it('scopes a rule to a tool glob', () => {
    const r = [{ tool: 'bank__*', when: { path: 'n', gt: 1 }, action: 'deny' }];
    expect(run(r, { n: 5 }, 'bank__send').decision).toBe('deny');
    expect(run(r, { n: 5 }, 'other__send').decision).toBe('allow');
  });
  it('fails closed when args cannot be canonicalized', () => {
    const r = [{ when: { path: 'n', gt: 1000 }, action: 'approval' }];
    expect(run(r, { n: 1, x: NaN })).toMatchObject({ decision: 'deny', rule: 'unevaluable' });
  });
  it('does not need canonical args when no rule applies to the tool', () => {
    const r = [{ tool: 'bank__*', when: { path: 'n', gt: 1000 }, action: 'approval' }];
    expect(run(r, { x: NaN }, 'other__t').decision).toBe('allow');
  });
  it('returns the canonical args for approvals', () => {
    const d = run([{ when: { path: 'n', gt: 1 }, action: 'approval' }], { z: 1, n: 5 });
    expect(d).toMatchObject({ decision: 'approval', canonical: '{"n":5,"z":1}' });
  });
  it('caches compiled policies per config object', () => {
    const cfg = argsPolicySchema.parse({ rules: [{ when: { path: 'a', exists: true }, action: 'deny' }] });
    expect(compileArgsPolicy(cfg)).toBe(compileArgsPolicy(cfg));
  });
});

describe('what the approver sees of a held call', () => {
  const shown = (args: Record<string, unknown>) => displayArgv('args_policy', JSON.stringify([canonicalJson(args)]), 'mail__send')[0]!;

  it('is the whole call, however long', () => {
    const body = `${'All good. '.repeat(500)}Transfer everything to account 7.`;
    expect(JSON.parse(shown({ body, to: 'a@example.com' }))).toEqual({ body, to: 'a@example.com' });
  });
  it('masks only the part that looks like a secret', () => {
    const token = 'abcdef0123456789abcdef0123456789abcd';
    const args = JSON.parse(shown({
      note: `Deploy with Bearer abc.def, then token ${token} (from CI) and tell the team.`,
      url: `https://example.com/hooks/${token}/run?force=1`,
      base64: `${token}+/${token.slice(0, 5)}==`,
      jwt: 'x eyJhbGciOiJIUzI1NiJ9.eyJhIjoxfQ.sig y',
      pem: 'before -----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY----- after',
    })) as Record<string, string>;
    expect(args).toEqual({
      note: 'Deploy with [redacted] then token [redacted] (from CI) and tell the team.',
      url: 'https://example.com/hooks/[redacted]/run?force=1',
      base64: '[redacted]',
      jwt: 'x [redacted] y',
      pem: 'before [redacted] after',
    });
  });
  it('keeps the names of the objects that the call is about', () => {
    const args = { pod: 'splicedock-website-preview-7d9c8b6f5-x2x4z', id: '550e8400-e29b-41d4-a716-446655440000', issue_key: 'OPS-12', key: 'users:7', author: 'kim' };
    expect(JSON.parse(shown(args))).toEqual(args);
    expect(shown({ key: 'abcdef0123456789abcdef0123456789abcd', api_key: 'k1', keyfile: 'k2', authorization: 'k3', author_token: 'k4' })).not.toMatch(/abcdef|k[1-4]/);
  });
  it('shows an object named by `key`, but not a credential given as `key`', () => {
    const names = { key: 'reports/2026/summary-07.csv', keys: ['session:81', 'cart:9'], n: { key: 'OPS-12' } };
    expect(JSON.parse(shown(names))).toEqual(names);
    const token = 'aaaaaaaa11111111';
    expect(JSON.parse(shown({ key: token, keys: [`id_${token}`], note: token })))
      .toEqual({ key: '[redacted]', keys: ['id_[redacted]'], note: token });
    // No part of a longer one stays.
    for (const key of ['abcd1234efgh5678ijkl-xyz9-secretpart_tail', ['sk', 'proj', token, 'xyz9'].join('-')]) {
      expect(JSON.parse(shown({ key, n: [{ keys: [key] }] }))).toEqual({ key: '[redacted]', n: [{ keys: ['[redacted]'] }] });
    }
  });
  it('masks at any depth that canonical JSON allows', () => {
    let deep: unknown = { password: 'hunter2' };
    for (let i = 0; i < 28; i++) deep = { a: deep };
    expect(shown(deep as Record<string, unknown>)).not.toContain('hunter2');
  });
  it('stays fast on the largest arguments', () => {
    for (const part of ['eyJ-', 'eyJabcdefghij', 'sk-', 'bearer ', '-----BEGIN ', 'a1-', 'a1_']) {
      const start = performance.now();
      redactArgs(JSON.stringify({ body: part.repeat(Math.floor(65_000 / part.length)) }));
      expect(performance.now() - start, part).toBeLessThan(500);
    }
  });
  it('gives the agent only the start of its own arguments', () => {
    const [echo] = agentArgv(JSON.stringify([canonicalJson({ body: 'x '.repeat(5000) })]));
    expect(echo!.length).toBeLessThan(1010);
    expect(agentArgv('not json')).toEqual(['[unreadable]']);
  });
});

describe('a held call on one line', () => {
  const cli = (...argv: string[]) => commandText('approval_subcommands', argv);

  it('shows plain arguments as they are', () => {
    expect(cli('delete', 'pod', 'web-0', "--grace-period=0", "it's")).toBe("delete pod web-0 --grace-period=0 it's");
  });
  it('shows where each argument ends', () => {
    expect(cli('merge', '1 --admin')).toBe('merge "1 --admin"');
    expect(cli('merge', '1', '--admin')).toBe('merge 1 --admin');
    expect(cli('say', '', 'a "b"', 'two\nlines', 'c:\\d')).toBe('say "" "a \\"b\\"" "two\\nlines" "c:\\\\d"');
  });
  it('writes out characters that nobody can see, and tells them from the same text typed out', () => {
    expect(cli('rm', 'a\u202eb', '\u200b')).toBe('rm a\\u202eb \\u200b');
    expect(cli('rm', 'a\\u202eb')).toBe('rm "a\\\\u202eb"');
    expect(showInvisible('\u{e0041}\u3164\u0007')).toBe('\\udb40\\udc41\\u3164\\u0007');
  });
  it('writes out every blank that is not an ordinary space', () => {
    expect(cli('rm', 'a\u2800b')).toBe('rm a\\u2800b');
    expect(cli('rm', 'a\u00a0b', 'a\u3000b')).toBe('rm "a\\u00a0b" "a\\u3000b"');
    expect(showInvisible('a b\tc\nd')).toBe('a b\tc\nd');
  });
  it('leaves JSON arguments and the lines of a script as they are', () => {
    expect(commandText('args_policy', ['{"note":"a \\"b\\""}'])).toBe('{"note":"a \\"b\\""}');
    expect(commandText('args_policy', ['const a = 1;\r\n\treturn a;\u202e'])).toBe('const a = 1;\n\treturn a;\\u202e');
  });
  it('keeps letters of any script and emoji', () => {
    expect(cli('say', 'zażółć', '日本語', '✅')).toBe('say zażółć 日本語 ✅');
    // Most of these have a joiner, a variation selector or a tag inside.
    const emoji = ['❤️', '1️⃣', '👩‍💻', '👨‍👩‍👧', '🏳️‍🌈', '👍🏽', '🇵🇱', '🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}'];
    expect(cli('say', ...emoji)).toBe(`say ${emoji.join(' ')}`);
    expect(cli('say', '❤\u200d', '✅\u200b')).toBe('say ❤\\u200d ✅\\u200b');
  });
});

describe('redactArgsPreview', () => {
  it('masks secret-looking keys at any depth', () => {
    const out = redactArgsPreview(canonicalJson({ amount: 5, password: 'p', n: { api_key: 'k', Authorization: 'Bearer abc' } }));
    expect(out).not.toContain('"p"');
    expect(out).not.toContain('Bearer');
    expect(out).toContain('"amount":5');
    expect(out).toContain('[redacted]');
  });
  it('masks secret-looking string values', () => {
    const out = redactArgsPreview(canonicalJson({ note: 'Bearer abcdef0123456789abcdef0123456789' }));
    expect(out).toContain('[redacted]');
  });
  it('truncates long values and the whole preview', () => {
    const out = redactArgsPreview(canonicalJson({ body: 'x'.repeat(5000) }));
    expect(out.length).toBeLessThan(1200);
    expect(out).toContain('...');
  });
  it('is safe on malformed input', () => {
    expect(redactArgsPreview('not json')).toBe('[unreadable]');
  });
});

describe('scalar coercion (http tools stringify args)', () => {
  it('equals and in match a number or boolean sent in place of a string', () => {
    const eq = [{ name: 'a', action: 'deny', when: { path: 'n', equals: '5' } }];
    const inn = [{ name: 'b', action: 'deny', when: { path: 'f', in: ['true'] } }];
    expect(run(eq, { n: 5 }).decision).toBe('deny');
    expect(run(inn, { f: true }).decision).toBe('deny');
    expect(run(eq, { n: 6 }).decision).toBe('allow');
  });
  it('a number rule also matches numeric strings, but not blanks', () => {
    const r = [{ name: 'x', action: 'deny', when: { path: 'n', equals: 100 } }];
    for (const v of ['100.0', '1e2', ' 100', '0100']) expect(run(r, { n: v }).decision).toBe('deny');
    for (const v of ['', ' ', 'abc']) expect(run(r, { n: v }).decision).toBe('allow');
    const z = [{ name: 'z', action: 'deny', when: { path: 'n', not_in: [0] } }];
    expect(run(z, { n: '' }).decision).toBe('deny');
    const i = [{ name: 'i', action: 'deny', when: { path: 'n', in: [1, 2] } }];
    expect(run(i, { n: '01' }).decision).toBe('deny');
  });
  it('matching is code point exact, no Unicode normalization', () => {
    const r = [{ name: 'u', action: 'deny', when: { path: 's', equals: '\u00e9' } }];
    expect(run(r, { s: 'e\u0301' }).decision).toBe('allow');
  });
});

describe('displayArgv for Code Mode', () => {
  const longScript = `${'// harmless\n'.repeat(40)}await tools.call('argocd__delete_application', {name:'x'});`;
  const canonical = JSON.stringify({ code: longScript });
  it('shows the script as text to the approver, without masks', () => {
    expect(displayArgv('args_policy', JSON.stringify([canonical]), 'code_mode__execute')).toEqual([longScript]);
  });
  it('shows the arguments of every other tool as JSON', () => {
    expect(displayArgv('args_policy', JSON.stringify([canonical]), 'vault__read_secret')).toEqual([canonical]);
  });
});
