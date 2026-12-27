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
    for (const form of forms(workflow)) expect(await mask(form)).toEqual(form);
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

  describe('ids', () => {
    // Made up. The first begin with the time, as real ones do.
    const ulid = ['01JGQX4M', '7Z5T9K2W', 'HB3RNV8CDE'].join('');
    const mongo = ['676ea1f0', 'c3d94b7a', '51e8f2ab'].join('');
    const uuid = '0b2c9a4e-1f7d-4c2b-9e55-3a7d1c0f8b21';
    const file = ['1q7ZrK2mW9xTb', '4LpVn8YcHs3GdQ6f', '_Jw5RkB1uXeZ0-NyA'].join('');

    it.each([['a ULID', ulid], ['in small letters', ulid.toLowerCase()], ['of MongoDB', mongo], ['with a word', `job_${ulid}`], ['of any form', key]])('keeps one wherever it stands: %s', async (_, id) => {
      const value = {
        id, parent: { ref: id }, [id]: 1, url: `https://app.example.com/jobs/${id}/logs`, file: `https://files.example.com/${id}.pdf`,
        message: `Job ${id} is done\n${id}\t${id}`, next: `https://api.example.com/jobs?cursor=${id}&limit=50`,
      };
      for (const form of forms(value)) expect(await mask(form)).toEqual(form);
    });

    it.each([ulid, ulid.toLowerCase(), mongo, uuid, `job_${ulid}`, `runner-${uuid}-x7k2p`, `web-${mongo}-7c9f8b6d5-x7k2p`])('knows one of an exact form without a name: %s', async id => {
      for (const value of forms({ log: `12:03:44 started ${id}\n${id} https://app.example.com/jobs/${id}/logs` })) expect(await mask(value)).toEqual(value);
    });

    it('keeps the address of a file at Google', async () => {
      const value = { text: `Plan: https://docs.google.com/document/d/${file}/edit, https://drive.google.com/drive/folders/${file}?usp=sharing` };
      expect(await mask(value)).toEqual(value);
    });

    it.each([
      ['a name says so', { api_key: ulid }], ['a name says so, next to its id', { id: key, api_key: key }], ['a parameter says so', { url: `https://app.example.com/login?token=${ulid}` }],
      ['a header says so', { id: ulid, curl: `-H "Authorization: Bearer ${ulid}"` }], ['a word says so', { text: `the secret is ${ulid}` }],
    ])('masks one if %s', async (_, value) => {
      for (const form of forms(value)) {
        const masked = JSON.stringify(await mask(form));
        expect(masked).not.toContain(ulid);
        expect(masked).not.toContain(key);
      }
    });

    it('gives a secret the same placeholder, whether it is called an id elsewhere or not', async () => {
      const [placeholder] = /\[secret-[0-9a-f]{4}\]/.exec(JSON.stringify(await mask({ api_key: key }))) ?? [];
      expect(await mask({ id: key, api_key: key })).toEqual({ id: placeholder, api_key: placeholder });
    });

    it('does not take names in code for secrets', async () => {
      const text = 'login(user_id: Optional[int], password: Optional[str])\nclient_id = CLIENT_ID_2\nserialVersionUID = 6285873427974823019L;';
      expect(await mask({ text })).toEqual({ text });
    });

    it('keeps numbers without quotes, long digits and a checksum next to an id', async () => {
      const value = { id: 1234567890123, uid: 1.2345678901234567e+30, message: `\b${mongo}\f${key}`, sha: 'ab'.repeat(40), run_id: key };
      expect(await mask(value)).toEqual(value);
    });
  });

  it('masks a password from the environment that has an id in it', async () => {
    const secrets = [`${key}/part`, `x9/${key}+${key}`, `"${key}"\\${key}`];
    const own = createHooks({ variables: Object.fromEntries(secrets.map((secret, i) => [`SERVICE_${i}_PASSWORD`, secret])) });
    try {
      for (const secret of secrets) for (const value of forms({ id: key, log: `got ${secret} from ${key}`, items: [secret] })) {
        const masked = JSON.stringify(await maskExceptHandles(value, own));
        expect(masked).not.toMatch(/\/part|x9|\+/);
        expect(masked.split('[secret-')).toHaveLength(3);
      }
    } finally { own.close(); }
  });

  it('finds a token next to a handle as well as without one', async () => {
    for (const value of forms({ id: key, access_token: `evt_${key}`, cursor: key })) {
      const masked = JSON.stringify(await mask(value));
      expect(masked).not.toContain(`evt_${key}`);
      expect(masked).toContain(key);
    }
  });

  it('takes a name for its own use that no text has', async () => {
    const value = { a: 'item_aaaa0_ item_aaab0_ item_item_aaac', item_aaaa1_: 1, cursor: key };
    for (const form of forms(value)) expect(await mask(form)).toEqual(form);
  });

  it('asks only once if there is no handle, and rejects if the masker does', async () => {
    const plain = { mask: vi.fn(async (json: string) => json), maskKnown: vi.fn(async (json: string) => json) } satisfies SecretMasker;
    await maskExceptHandles({ a: 'b' }, plain);
    expect(plain.mask).toHaveBeenCalledTimes(1);
    expect(plain.maskKnown).not.toHaveBeenCalled();
    const fails = async (): Promise<never> => { throw new Error('hooks_timeout'); };
    await expect(maskExceptHandles({ cursor: key }, { ...plain, mask: fails })).rejects.toThrow('hooks_timeout');
    await expect(maskExceptHandles({ cursor: key }, { ...plain, maskKnown: fails })).rejects.toThrow('hooks_timeout');
  });

  it('does without its own ways if the answer is no JSON after them, and rejects if it never is', async () => {
    const value = { cursor: key, a: 'hunter7' };
    const odd: SecretMasker = { mask: async json => (json.includes('cursor') ? json.replace('hunter7', '[secret]') : `${json}}`), maskKnown: async json => json };
    expect(await maskExceptHandles(value, odd)).toEqual({ cursor: key, a: '[secret]' });
    await expect(maskExceptHandles(value, { ...odd, mask: async () => 'hello' })).rejects.toThrow(new Error('hooks_unexpected_answer'));
  });

  it('shows the masker everything as it is if it keeps taking checksums for secrets', async () => {
    const seen: string[] = [];
    const eager: SecretMasker = {
      mask: async json => { seen.push(json); return json.replace(/[0-9a-f]{32}/, '[secret]'); },
      maskKnown: async json => json,
    };
    const value = { items: ['a', 'b', 'c', 'd'].map(letter => ({ id: letter + key })) };
    expect(await maskExceptHandles(value, eager)).toEqual(value);
    expect(seen).toHaveLength(3);
  });
});
