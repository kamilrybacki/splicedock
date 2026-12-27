import { describe, expect, it } from 'vitest';
import { countSecrets, hasPlaceholder, maskResult as maskOrNull } from '../../../src/services/mcp-guard/mask-result.js';
import type { SecretMasker } from '../../../src/contracts/outbound/secret-masker.js';

// Assembled here, so that scanners do not take these for keys.
const KEY = 'sk-' + 'a1'.repeat(12);
const PEM = ['-----BEGIN ', 'PRIVATE KEY-----\nabc\n-----END ', 'PRIVATE KEY-----'].join('');

/** Works like sito on JSON: `hunter7` is the secret, and so is the number 48151623. */
const masker: SecretMasker = {
  mask: async json => json.replaceAll('hunter7', '[secret]').replace(/(?<=":\s*)48151623/g, '"[secret]"'),
  maskKnown: async json => json,
};
/** One that answers with something else. */
const answers = (value: (value: unknown) => unknown): SecretMasker => ({ mask: async json => JSON.stringify(value(JSON.parse(json))), maskKnown: async json => json });
const PLACEHOLDER = ['[secret', '-1a2b]'].join('');
async function maskResult(...args: Parameters<typeof maskOrNull>) {
  const masked = await maskOrNull(...args);
  if (masked === null) throw new Error('a part of the result was lost');
  return masked;
}
const text = (value: string) => ({ content: [{ type: 'text', text: value }] });

describe('maskResult', () => {
  it('masks text and structured content, counts, and keeps everything else', async () => {
    const result = {
      content: [{ type: 'text', text: 'user kamil, password hunter7' }, { type: 'image', data: 'aGk=', mimeType: 'image/png' }],
      structuredContent: { db: { password: 'hunter7', port: 5432 }, list: ['a', null, true] },
      isError: false, _meta: { id: 'hunter7' },
    };
    const { result: clean, masked } = await maskResult(result, masker);
    expect(masked).toBe(2);
    expect(clean).toEqual({
      content: [{ type: 'text', text: 'user kamil, password [secret]' }, result.content[1]],
      structuredContent: { db: { password: '[secret]', port: 5432 }, list: ['a', null, true] },
      isError: false, _meta: { id: 'hunter7' },
    });
  });

  it('returns the very same result if there is nothing to mask', async () => {
    const result = text('all good');
    expect(await maskResult(result, masker)).toEqual({ result, masked: 0 });
    expect((await maskResult(result, masker)).result).toBe(result);
    expect(await maskResult({}, masker)).toEqual({ result: {}, masked: 0 });
  });

  it('does not count placeholders that were there before', async () => {
    expect((await maskResult(text('a [secret-1a2b] and hunter7'), masker)).masked).toBe(1);
  });

  it.each([
    ['{"password": 48151623, "n": 1}', '{"password": "[secret]", "n": 1}'],
    ['{"note": "say \\"hi\\": hunter7", "password": 48151623}', '{"note": "say \\"hi\\": [secret]", "password": "[secret]"}'],
    ['[{"password":  48151623}]', '[{"password":  "[secret]"}]'],
  ])('keeps JSON inside of a text valid: %s', async (before, after) => {
    const { result } = await maskResult(text(before), masker);
    const got = String(result.content?.[0]?.['text']);
    expect(got).toBe(after);
    expect(() => JSON.parse(got) as unknown).not.toThrow();
  });

  it('leaves the quotes of text alone that is no JSON', async () => {
    expect((await maskResult(text('{password: hunter7}'), masker)).result).toEqual(text('{password: [secret]}'));
  });

  it('masks what the patterns know even if the masker leaves it', async () => {
    const idle = answers(value => value);
    const { result, masked } = await maskResult({ ...text(`key ${KEY}, ${PEM}`), structuredContent: { [KEY]: 'x' } }, idle);
    expect(masked).toBe(3);
    expect(result).toEqual({ ...text('key [secret], [secret]'), structuredContent: { '[secret]': 'x' } });
  });

  it('keeps names that only look like a key', async () => {
    const page = text('pip install sk-learn-is-a-library-for-machine-learning, Authorization: Bearer YOUR_ACCESS_TOKEN_GOES_HERE');
    expect((await maskResult(page, answers(value => value))).result).toBe(page);
  });
});

describe('keys of an object that are the same after masking', () => {
  const idle = answers(value => value);

  it.each([
    [{ [KEY]: 1, '[secret]': 2 }],
    [{ list: [{ [KEY]: 1, [`${KEY}0`]: 2 }] }],
  ])('gives up instead of losing a field: %j', async structuredContent => {
    expect(await maskOrNull({ content: [], structuredContent }, idle)).toBeNull();
  });

  it('gives up if the masker lost one', async () => {
    const lossy = answers(() => ({ content: [], structuredContent: { '[secret]': 2 } }));
    expect(await maskOrNull({ content: [], structuredContent: { hunter7: 1, hunter8: 2 } }, lossy)).toBeNull();
  });

  it('counts a change even if there are not more placeholders than before', async () => {
    const swap = answers(() => ({ content: [{ type: 'text', text: 'gone' }] }));
    expect(await maskOrNull(text('[secret]'), swap)).toEqual({ result: text('gone'), masked: 1 });
  });
});

describe('placeholders in arguments', () => {
  it.each([
    [{ password: PLACEHOLDER }, true],
    [{ files: [{ body: 'A=1\nB=[secret]\n' }] }, true],
    [{ '[secret-00ff]': 1 }, true],
    [{ text: 'the [secrets] of [secret-agent] and secret-1a2b' }, false],
    [{}, false],
    [undefined, false],
  ])('%j', (args, found) => {
    expect(hasPlaceholder(args)).toBe(found);
  });

  it('finds one however deeply it is nested', () => {
    let deep: unknown = '[secret-1a2b]';
    for (let i = 0; i < 100_000; i++) deep = [deep];
    expect(hasPlaceholder(deep)).toBe(true);
  });

  it('counts secrets without changing anything', async () => {
    const args = { a: 'hunter7 hunter7', b: 'x' };
    expect(await countSecrets(args, masker)).toBe(2);
    expect(await countSecrets({ a: 'x' }, masker)).toBe(0);
    expect(args).toEqual({ a: 'hunter7 hunter7', b: 'x' });
  });
});
