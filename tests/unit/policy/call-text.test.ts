import { describe, expect, it } from 'vitest';
import { callHtml, commandStart, commandText, showExactly } from '../../../src/services/policy/call-text.js';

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
    expect(showExactly('\u{e0041}\u3164\u0007')).toBe('\\udb40\\udc41\\u3164\\u0007');
  });
  it('writes out every blank that is not an ordinary space', () => {
    expect(cli('rm', 'a\u2800b')).toBe('rm a\\u2800b');
    expect(cli('rm', 'a\u00a0b', 'a\u3000b')).toBe('rm "a\\u00a0b" "a\\u3000b"');
    expect(showExactly('a b\tc\nd')).toBe('a b\tc\nd');
  });
  it('leaves JSON arguments and the lines of a script as they are', () => {
    expect(commandText('args_policy', ['{"note":"a \\"b\\""}'])).toBe('{"note":"a \\"b\\""}');
    expect(commandText('args_policy', ['const a = 1;\r\n\treturn a;\u202e'])).toBe('const a = 1;\n\treturn a;\\u202e');
  });
  it('writes out letters of another alphabet inside a Latin word, and no others', () => {
    expect(cli('clone', 'https://\u0430pi.example.com')).toBe('clone https://\\u0430pi.example.com');
    expect(cli('say', 'исправить', 'API-клиент', 'Ωmega', 'Δ', 'naïve')).toBe('say исправить API-клиент \\u03a9mega Δ naïve');
  });
  it('writes out a character next to letters without touching them', () => {
    expect(showExactly('\u202eпривет')).toBe('\\u202eпривет');
  });
  it('keeps letters of any script and emoji', () => {
    expect(cli('say', 'zażółć', '日本語', '✅')).toBe('say zażółć 日本語 ✅');
    // Most of these have a joiner, a variation selector or a tag inside.
    const emoji = ['❤️', '1️⃣', '👩‍💻', '👨‍👩‍👧', '🏳️‍🌈', '👍🏽', '🇵🇱', '🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}'];
    expect(cli('say', ...emoji)).toBe(`say ${emoji.join(' ')}`);
    expect(cli('say', '❤\u200d', '✅\u200b')).toBe('say ❤\\u200d ✅\\u200b');
  });
  it('gives up on emoji in a very long text, which would take too long', () => {
    expect(showExactly(`${'x'.repeat(50_000)}❤️`)).toMatch(/x❤\\ufe0f$/);
  });
});

describe('the start of a held call, for a list', () => {
  const start = (max: number, ...argv: string[]) => commandStart('approval_subcommands', argv, max);

  it('is the whole call when that fits, and cut with a sign when not', () => {
    expect(start(80, 'merge', '1 --admin', '')).toBe('merge "1 --admin" ""');
    expect(start(8, 'merge', '12')).toBe('merge 12');
    expect(start(8, 'merge', '123')).toBe('merge 12…');
    expect(start(8, 'x\u200b')).toBe('x\\u200b');
    expect(start(6, 'x\u200b')).toBe('x\\u200…');
    expect(commandStart('args_policy', ['a\r\nb\r\nc'], 5)).toBe('a\nb\n…');
    expect(start(4, ...Array<string>(4096).fill('a'))).toBe('a a …');
  });
  it('takes no longer for a long call', () => {
    const long = ['pr', 'comment', '👨'.repeat(500_000)];
    const from = performance.now();
    for (let row = 0; row < 200; row++) expect(start(300, ...long)).toHaveLength(301);
    expect(performance.now() - from).toBeLessThan(2000);
  });
});

describe('a held call as HTML', () => {
  const html = (...argv: string[]) => callHtml(commandText('approval_subcommands', argv), text => text.replace(/"/g, '&quot;').replace(/</g, '&lt;'));

  it('gives each run of right-to-left letters its own element, so that the arguments keep their order', () => {
    expect(html('merge', 'אב', '2024', '7')).toBe('merge <bdi>אב</bdi> 2024 7');
    expect(html('merge', 'اب', 'تث')).toBe('merge <bdi>اب</bdi> <bdi>تث</bdi>');
    expect(html('push', 'אב/7/גד<')).toBe('push <bdi>אב</bdi>/7/<bdi>גד</bdi>&lt;');
  });
  it('keeps the words of one argument together', () => {
    expect(html('say', 'שלום עולם 7')).toBe('say &quot;<bdi>שלום עולם</bdi> 7&quot;');
  });
});
