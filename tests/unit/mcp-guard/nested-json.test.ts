import { afterAll, describe, expect, it } from 'vitest';
import { createHooks } from '../../../src/services/mcp-guard/adapters/hooks/index.js';
import { maskExceptHandles } from '../../../src/services/mcp-guard/handles.js';
import { unfold } from '../../../src/services/mcp-guard/nested-json.js';

// Put together here, because scanners read this file as well.
const word = ['kw7tz', '4mn'].join('');
const commit = ['9f86d081884c', '7d659a2feaa0', 'c55ad015a3bf4f1b'].join('');
const hooks = createHooks({ variables: {} });
afterAll(() => { hooks.close(); });

describe('unfold', () => {
  it.each([
    ['nothing nested', { a: 'b', c: ['{no json', '[1'] }],
    ['JSON in a text', { text: JSON.stringify({ a: 'x\ny', b: [1, null] }, null, 2) }],
    ['three levels, twice', { a: JSON.stringify({ b: JSON.stringify({ c: 'x\ny' }) }), d: JSON.stringify([JSON.stringify([1])]) }],
    ['JSON on every line', { log: '{"a":1}\n{"a":"\\n"}\n\n' }],
    ['a name of a field that is JSON', { '{"a":1}': 1 }],
  ])('gives back what it got: %s', (_, value) => {
    const json = JSON.stringify(value);
    const { text, fold } = unfold(json, 'mark');
    expect(fold(text)).toBe(json);
    expect(text).not.toMatch(/\\\\n|\\"/);
  });

  it('keeps the way a text was escaped, and puts back what has changed', () => {
    const json = '{"a":"\\u007b\\"b\\":1}","c":"{\\"d\\":2}"}';
    const { text, fold } = unfold(json, 'mark');
    expect(fold(text.replace('2', '"x"'))).toBe('{"a":"\\u007b\\"b\\":1}","c":"{\\"d\\":\\"x\\"}"}');
  });

  it('copes with a long string of escapes', () => {
    const json = JSON.stringify({ a: '\\"'.repeat(300_000), b: `[${'['.repeat(100_000)}` });
    const { text, fold } = unfold(json, 'mark');
    expect(fold(text) === json).toBe(true);
  });
});

describe('JSON in a text', () => {
  const nested = (value: unknown) => [{ text: JSON.stringify(value) }, { text: JSON.stringify(value, null, 2) }, { text: JSON.stringify({ body: JSON.stringify(value) }) }];

  it('keeps a commit or an id after a line break', async () => {
    const value = { log: `Changes\n${commit} first\n${commit} second\n0b2c9a4e-1f7d-4c2b-9e55-3a7d1c0f8b21\tdone` };
    for (const form of nested(value)) expect(await maskExceptHandles(form, hooks)).toEqual(form);
  });

  it('masks a password after one, and a number gets quotes', async () => {
    for (const form of nested({ env: `PORT=1\nDB_PASSWORD=${word}\n`, password: 48151623 })) {
      expect(await maskExceptHandles(form, hooks)).toEqual({
        text: form.text.replace(word, '[secret]').replace(/(?<=password(\\*)": ?)48151623/, '$1"[secret]$1"'),
      });
    }
  });
});
