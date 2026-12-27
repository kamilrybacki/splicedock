// Handles: values that a tool returns so that the next call can send them back, such as `nextPageToken`. Many look like a secret,
// and their names have the word "token" in them. Masked, they are useless: the agent can't get the second page of a list, because
// a call with a placeholder is refused.
//
// So sito gets to see them under a name that says nothing. Everything else stays where it is, so it still finds a password from the
// environment or a key of a known form, in and around such a field.

import type { SecretMasker } from '../../contracts/outbound/secret-masker.js';

/** `"nextPageToken": "…"`, `cursor=…`, `Next page token: …`, also in JSON that is inside of a text. */
const NAMED = /(?:\\[nrt])?((?:[A-Za-z]{1,20} ){0,2}[\w.$-]{2,40})(?:\\{0,3}["'`])?\s{0,20}[:=]\s{0,20}(?:\\{0,3}["'`])?([^\s"'`\\,;&<>{}()[\]]{8,})/g;
/** The names of handles, in small letters and without signs. */
const HANDLE = /(?:page|next|prev|previous|continuation|sync|resume|skip|scroll|pagination|delta|upload)token$|cursor$|^continue$|(?:cache|object|storage|blob|idempotency)key$/;
/** `id`, `uid`, `run_id`, `threadId`. `JSESSIONID` and `sessionid` are cookies, and `valid` is a word. */
const ID = /(?:^|[_\-. ])(?:[Ii]d|ID|[Uu]id|UID|uuid)$|[a-z0-9](?:Id|ID|Uid|UID)$/;
const PARTS_OF_A_LOGIN = /key|secret|token|pass|auth|cookie/;

/** How a workflow of n8n says which credentials it uses: `"credentials": {"githubApi": {"id": "…", "name": "GitHub"}}`. */
const REFERENCE = /"(credentials)":\{(?:"\w{1,60}":\{"id":"[\w-]{1,40}","name":"[^"\\]{0,200}"\},?){1,20}\}/g;

/** A link that works for some minutes, because it is signed. Whoever asked for it needs all of it. */
const LINK = /https?:\/\/(?:[^\s"'`<>\\]|\\{1,3}u0026){10,4000}/g;
const EXPIRES = /(?:[?&]|u0026)(?:X-Amz-Expires|X-Goog-Expires|Expires|se)=/;
const PARAMETER = /(?:[?&]|u0026)([\w-]{1,40})=([^\s"'`&\\<>]{8,})/g;

interface Handle {
  /** Where its name is in the JSON, and what follows it up to the end of the value. */
  readonly at: number;
  readonly name: string;
  readonly rest: string;
}

function isHandle(name: string, value: string): boolean {
  const small = name.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  if (HANDLE.test(small)) return true;
  // Where a file is in a bucket: `"Key": "backup/2026/12.tar.gz"`.
  if (name === 'Key') return value.includes('/');
  return ID.test(name) && !PARTS_OF_A_LOGIN.test(small);
}

function findHandles(json: string): readonly Handle[] {
  const found: Handle[] = [];
  const add = (start: number, whole: string, name: string): void => {
    const inside = whole.indexOf(name);
    found.push({ at: start + inside, name, rest: whole.slice(inside + name.length) });
  };
  for (const { index, 0: whole, 1: name = '', 2: value = '' } of json.matchAll(NAMED)) if (isHandle(name, value)) add(index, whole, name);
  for (const { index, 0: whole, 1: name = '' } of json.matchAll(REFERENCE)) add(index, whole, name);
  for (const { index, 0: link } of json.matchAll(LINK)) {
    if (!EXPIRES.test(link)) continue;
    for (const { index: inside, 0: whole, 1: name = '' } of link.matchAll(PARAMETER)) add(index + inside, whole, name);
  }
  // A name in a link can be found twice.
  let end = -1;
  return found.sort((a, b) => a.at - b.at).filter(({ at, name }) => {
    if (at < end) return false;
    end = at + name.length;
    return true;
  });
}

/** Names that say nothing about a value. The network of sito guesses, so a handle that is masked under one gets the next. */
const NEUTRAL = ['etag', 'checksum', 'cursor'];

/** Undefined if it is no JSON. The message of the error would quote the text. */
function parse(json: string): unknown {
  try { return JSON.parse(json) as unknown; } catch { return undefined; }
}

/** Masks a value, but not its handles because of their names. */
export async function maskExceptHandles(value: unknown, masker: SecretMasker): Promise<unknown> {
  const json = JSON.stringify(value);
  const handles = findHandles(json);
  if (handles.length === 0) return masker.mask(value);
  // No text has a name like that yet, so each of them can be found again.
  let mark = '_h';
  while (json.includes(mark)) mark += 'h';
  const tried = handles.map(() => 0);
  const nameOf = (i: number): string => `${NEUTRAL[tried[i] ?? 0] ?? ''}${mark}${i}_`;
  for (;;) {
    let last = 0;
    const parts = handles.flatMap(({ at, name }, i) => {
      const part = [json.slice(last, at), nameOf(i)];
      last = at + name.length;
      return part;
    });
    const renamed = parse(parts.join('') + json.slice(last));
    if (renamed === undefined) return masker.mask(value);
    const masked = JSON.stringify(await masker.mask(renamed));
    let again = false;
    const named = masked.replace(new RegExp(`(?:${NEUTRAL.join('|')})${mark}(\\d+)_`, 'g'), (found, index: string, at: number) => {
      const i = Number(index);
      const { name, rest } = handles[i] ?? { name: found, rest: '' };
      if (!masked.startsWith(rest, at + found.length) && (tried[i] ?? 0) < NEUTRAL.length - 1) {
        tried[i] = (tried[i] ?? 0) + 1;
        again = true;
      }
      return name;
    });
    if (!again) return parse(named) ?? masker.mask(value);
  }
}
