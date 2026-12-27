import { afterAll, describe, expect, it, vi } from 'vitest';
import type { SecretMasker } from '../../../src/contracts/outbound/secret-masker.js';
import { createHooks } from '../../../src/services/mcp-guard/adapters/hooks/index.js';
import { maskExceptHandles } from '../../../src/services/mcp-guard/handles.js';

// Put together here, because scanners read this file as well.
const word = ['kw7tz', '4mn'].join('');
const key = ['q7Zr', 'K2mW9xTb', '4LpVn8Yc', 'Hs3GdQ6f'].join('');
const github = ['ghp', '_', 'a1B2c3D4e5F6g7H8i9J0', 'k1L2m3N4o5P6q7R8'].join('');
const hooks = createHooks({ variables: { SOME_SERVICE_PASSWORD: word } });
afterAll(() => { hooks.close(); });
const mask = (value: unknown): Promise<unknown> => maskExceptHandles(value, hooks);
/** Each value as an object, as JSON in a text, and as that once more. */
const forms = (value: unknown): unknown[] => [value, { text: JSON.stringify(value, null, 2) }, { text: JSON.stringify({ body: JSON.stringify(value) }) }];

describe('maskExceptHandles', () => {
  it.each([
    'nextPageToken', 'next_page_token', 'NextToken', 'NextContinuationToken', 'continuationToken', 'nextSyncToken', 'uploadToken', 'cursor', 'endCursor', 'continue', '_scroll_id',
    'session_id', 'sessionId', 'threadId', 'id', 'run.id',
  ])('keeps what the next call has to send back: %s', async name => {
    for (const value of forms({ [name]: key, items: [1, 'two'] })) expect(await mask(value)).toEqual(value);
  });

  it('knows them in a sentence and in a list of settings', async () => {
    const text = `Found 50 of 120. Next page token: ${key}\ncursor=${key}\nPUSHER_APP_ID=\nPORT=1`;
    expect(await mask({ text })).toEqual({ text });
  });

  it.each('token access_token refreshToken secret_id client_secret password auth_id JSESSIONID'.split(' '))('masks what is a secret by its name: %s', async name => {
    for (const value of forms({ [name]: key })) expect(JSON.stringify(await mask(value))).not.toContain(key);
  });

  it('masks a password from the environment and a key of a known form under every name', async () => {
    const masked = JSON.stringify(await mask({ nextPageToken: word, cursor: github, id: github, text: `page token: ${word}` }));
    expect(masked).not.toContain(word);
    expect(masked).not.toContain(github);
  });

  it('masks all of a password from the environment, with a comma or a space in it as well', async () => {
    const odd = [`${key},pass`, `${key}&x=1`, `a ${key}`];
    const own = createHooks({ variables: { ONE_PASSWORD: odd[0], TWO_PASSWORD: odd[1], THREE_PASSWORD: odd[2] } });
    try {
      for (const secret of odd) for (const value of forms({ cursor: secret, id: secret })) {
        const masked = JSON.stringify(await maskExceptHandles(value, own));
        expect(masked).not.toContain(key);
      }
    } finally { own.close(); }
  });

  it('keeps the ids by which a workflow names its credentials, and masks the credentials themselves', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => key.slice(i % 9, (i % 9) + 16 - (i % 3)));
    const workflow = { nodes: ids.map(id => ({ credentials: { githubApi: { id, name: 'GitHub' } } })) };
    expect(await mask(workflow)).toEqual(workflow);
    expect(JSON.stringify(await mask({ credentials: { githubApi: { id: '1', name: 'GitHub', data: { accessToken: key } } } }))).not.toContain(key);
  });

  it('gives back a signed link in a field that is a handle itself', async () => {
    const value = { cursor: `https://example.com/x?Expires=9999999999&signature=${key}` };
    expect(await mask(value)).toEqual(value);
  });

  it('keeps a link that is signed and expires, and masks a key in one that does not', async () => {
    const signature = Array.from({ length: 64 }, (_, i) => ((i * 7 + 3) % 16).toString(16)).join('');
    const signed = `https://bucket.example.com/report.pdf?X-Amz-Expires=300&X-Amz-Signature=${signature}`;
    for (const value of forms({ url: signed })) expect(await mask(value)).toEqual(value);
    expect(JSON.stringify(await mask({ url: `https://api.example.com/v1?api_key=${key}&x=1` }))).not.toContain(key);
  });

  it('keeps the path of an object in a bucket', async () => {
    const value = { Contents: [{ Key: `backup/2026/12/${key.toLowerCase()}.tar.gz`, Size: 3 }] };
    expect(await mask(value)).toEqual(value);
  });

  it('masks the secrets around a handle, in every form', async () => {
    for (const value of forms({ nextPageToken: key, config: { password: word } })) {
      const masked = JSON.stringify(await mask(value));
      expect(masked).toContain(key);
      expect(masked).not.toContain(word);
    }
  });

  it('leaves texts alone that look like the names it uses meanwhile', async () => {
    const value = { a: 'etag_h0_ and etag_hh0_', etag_h0_: 1, cursor: key };
    expect(await mask(value)).toEqual(value);
  });

  it('asks only once if there is no handle, and rejects if the masker does', async () => {
    const plain = { mask: vi.fn(async (value: unknown) => value) } satisfies SecretMasker;
    await maskExceptHandles({ a: 'b' }, plain);
    expect(plain.mask).toHaveBeenCalledTimes(1);
    await expect(maskExceptHandles({ cursor: key }, { mask: async () => { throw new Error('hooks_timeout'); } })).rejects.toThrow('hooks_timeout');
  });
});
