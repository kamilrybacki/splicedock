// Handles: values that a tool returns so that the next call can send them back, such as `nextPageToken` or the id of a job. Many
// look like a secret, and some of their names have the word "token" in them. Masked, they are useless: the agent can't get the
// second page of a list, because a call with a placeholder is refused.
//
// So sito looks at a result twice. First its fixed rules see everything, with a name in place of `nextPageToken` that says
// nothing. A handle that they know is a secret, whatever it is called: a password from the environment, a key of a known form.
// All others get a checksum in their place, wherever they stand, and then sito looks for secrets in what is left, with its
// network. It leaves a checksum alone, unless something calls it a secret. In the end the handles are put back.

import { createHash } from 'node:crypto';
import type { SecretMasker } from '../../contracts/outbound/secret-masker.js';
import { unfold } from './nested-json.js';

/** `"nextPageToken": "…"`, `cursor=…`, `Next page token: …`, also in JSON that is inside of a text. */
const NAMED = /(?:\\[nrt])?((?:[A-Za-z]{1,20} ){0,2}[\w.$-]{2,40})(?:\\{0,3}["'`])?\s{0,20}[:=]\s{0,20}(?:\\{0,3}["'`])?([^\s"'`\\,;&<>{}()[\]]{8,})/g;
/** The names of handles, in small letters and without signs. */
const HANDLE = /(?:page|next|prev|previous|continuation|sync|resume|skip|scroll|pagination|delta|upload)token$|cursor$|^continue$|(?:cache|object|storage|blob|idempotency)key$/;
/** `id`, `uid`, `run_id`, `threadId`. `JSESSIONID` and `sessionid` are cookies, and `valid` is a word. */
const ID = /(?:^|[_\-. ])(?:[Ii]d|ID|[Uu]id|UID|uuid)$|[a-z0-9](?:Id|ID|Uid|UID)$/;
const PARTS_OF_A_LOGIN = /key|secret|token|pass|auth|cookie|^sk[_-]/;

/** How a workflow of n8n says which credentials it uses: `"credentials": {"githubApi": {"id": "…", "name": "GitHub"}}`. */
const REFERENCE = /"(credentials)":\s{0,40}\{(?:\s{0,40}"\w{1,60}":\s{0,40}\{\s{0,40}"id":\s{0,40}"[\w-]{1,40}",\s{0,40}"name":\s{0,40}"[^"\\]{0,200}"\s{0,40}\},?){1,20}\s{0,40}\}/g;

const LINK = /https?:\/\/(?:[^\s"'`<>\\]|\\{1,3}u0026){10,4000}/g;
/** In a link that works for some minutes, because it is signed. Whoever asked for it needs all of it. */
const EXPIRES = /(?:[?&]|u0026)(?:X-Amz-Expires|X-Goog-Expires|Expires|se)=/;
const PARAMETER = /(?:[?&]|u0026)([\w-]{1,40})=([^\s"'`&\\<>]{8,})/g;

/**
 * Ids of an exact form, which need no name: a UUID, a ULID and an id of MongoDB. The last two begin with the time, and it has to be
 * one between 2004 and 2039.
 */
const EXACT = /(?<![A-Za-z0-9])(?:[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}|01(?:[0-9A-HJKMNP-TV-Z]{24}|[0-9a-hjkmnp-tv-z]{24})|(?:4[c-f]|[56][0-9a-f]|7[0-9a-f])[0-9a-f]{22})(?![A-Za-z0-9])/;
/** What can be around one: `job_01JG…`, `runner-01jg…-x7k2p`. A long part with digits could be the secret that belongs to the id. */
const AROUND = /^(?:[A-Za-z]{0,20}|[A-Za-z0-9]{1,10})$/;
/** How many characters in front of an id say what it is. */
const NEARBY = 24;
/** The id of a file at Google is in its address. */
const GOOGLE_FILE = /https:\/\/(?:docs|drive)\.google\.com\/[\w/-]{1,60}\/(?:d|folders)\/([\w-]{20,80})/g;

/** A word, or the backslashes in front of one with what belongs to them: in `\n01JG…` the `n` is no part of the id. */
const WORD = /\\+(?:u[0-9A-Fa-f]{4}|[bfnrt])?|[\w-]{16,}/g;
/** What sito asks its network about. Shorter values, words, numbers and a UUID alone are none of its business. */
const IN_QUESTION = /^(?=.*\d)(?=.*[A-Za-z])(?!-?\d[\d.eE+-]*$)(?![0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$).{16,}$/;

interface Handle {
  /** Where its name is in the JSON, and where its value begins and ends. */
  readonly at: number;
  readonly name: string;
  readonly from: number;
  readonly to: number;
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
  const add = (start: number, whole: string, name: string, value: string): void => {
    const at = start + whole.indexOf(name);
    const to = value === '' ? at + name.length : start + whole.length;
    found.push({ at, name, from: to - value.length, to });
  };
  for (const { index, 0: whole, 1: name = '', 2: value = '' } of json.matchAll(NAMED)) if (isHandle(name, value)) add(index, whole, name, value);
  for (const { index, 0: whole, 1: name = '' } of json.matchAll(REFERENCE)) add(index, whole, name, '');
  for (const { index, 0: link } of json.matchAll(LINK)) {
    const expires = EXPIRES.test(link);
    for (const { index: inside, 0: whole, 1: name = '', 2: value = '' } of link.matchAll(PARAMETER)) {
      if (expires || isHandle(name, value)) add(index + inside, whole, name, value);
    }
  }
  // One in a link can be found twice.
  let end = 0;
  return found.sort((a, b) => a.at - b.at).filter(({ at, to }) => {
    if (at < end) return false;
    end = to;
    return true;
  });
}

function isId(word: string): boolean {
  const around = word.replace(EXACT, '');
  return around !== word && !PARTS_OF_A_LOGIN.test(around.toLowerCase()) && around.split(/[_-]/).every(part => AROUND.test(part));
}

/** Ids that say by themselves that they are one, unless there is something like `token=` in front of them. */
function findIds(json: string): Set<string> {
  const ids = new Set(Array.from(json.matchAll(GOOGLE_FILE), ([, id = '']) => id));
  const called = new Set<string>();
  for (const { index, 0: word } of json.matchAll(WORD)) {
    if (!IN_QUESTION.test(word) || !isId(word)) continue;
    const before = json.slice(Math.max(0, index - NEARBY), index).toLowerCase();
    (PARTS_OF_A_LOGIN.test(before) ? called : ids).add(word);
  }
  return new Set([...ids].filter(id => !called.has(id)));
}

function countWords(json: string): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const word of json.match(WORD) ?? []) counts.set(word, (counts.get(word) ?? 0) + 1);
  return counts;
}

const checksum = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 32);
const CHECKSUMS = /[0-9a-f]{32,}/g;

/** Puts back what a checksum stands for, and says which it has found. A letter of an escape or a digit can be right in front of one. */
function restore(text: string, ids: ReadonlyMap<string, string>): { readonly text: string; readonly found: ReadonlySet<string> } {
  const found = new Set<string>();
  const restored = text.replace(CHECKSUMS, digits => {
    let out = '';
    let last = 0;
    for (let at = 0; at + 32 <= digits.length; at++) {
      const id = ids.get(digits.slice(at, at + 32));
      if (id === undefined) continue;
      found.add(id);
      out += digits.slice(last, at) + id;
      last = at + 32;
      at = last - 1;
    }
    return out + digits.slice(last);
  });
  return { text: restored, found };
}

/** Undefined if it is no JSON. The message of the error would quote the text. */
function parse(json: string): unknown {
  try { return JSON.parse(json) as unknown; } catch { return undefined; }
}

/**
 * A name for handles that no text has yet, so each of them can be found again. It says nothing: after a word such as `etag`, sito would
 * also take the token next to it for a checksum.
 */
function freeName(json: string): string {
  const taken = new Set(Array.from(json.matchAll(/item_(?=([a-z]{4}))/g), ([, letters]) => letters));
  let i = 0;
  let letters: string;
  do {
    letters = [17576, 676, 26, 1].map(place => String.fromCharCode(97 + (Math.floor(i / place) % 26))).join('');
    i++;
  } while (taken.has(letters));
  return `item_${letters}`;
}

/** After that many, all values are shown to sito as they are. */
const MOST_ROUNDS = 2;

/** Masks JSON, but not its handles because of how they look or what they are called. */
async function maskText(json: string, mark: string, masker: SecretMasker): Promise<string> {
  const handles = findHandles(json);
  if (handles.length === 0 && findIds(json).size === 0) return masker.mask(json);

  const marks = new RegExp(`${mark}(\\d+)_`, 'g');
  /** The JSON with other names, and with something else in place of its handles and wherever else they stand. */
  const rewrite = (insteadOf: (id: string) => string | undefined): string => {
    const words = (text: string): string => text.replace(WORD, word => insteadOf(word) ?? word);
    let last = 0;
    const parts = handles.flatMap(({ at, name, from, to }, i) => {
      const id = json.slice(from, to);
      const part = [words(json.slice(last, at)), `${mark}${i}_`, json.slice(at + name.length, from), insteadOf(id) ?? words(id)];
      last = to;
      return part;
    });
    return parts.join('') + words(json.slice(last));
  };

  const renamed = rewrite(() => undefined);
  const known = await masker.maskKnown(renamed);
  const intact = new Set<number>();
  for (const { index, 0: found, 1: i } of known.matchAll(marks)) {
    const handle = handles[Number(i)];
    if (handle && known.startsWith(json.slice(handle.at + handle.name.length, handle.to), index + found.length)) intact.add(Number(i));
  }
  const held = handles.map(({ from, to }) => json.slice(from, to));
  const harmless = findIds(known);
  held.forEach((id, i) => { if (intact.has(i) && IN_QUESTION.test(id)) harmless.add(id); });
  // A value can stand under several names, and one of them can say that it is a secret.
  held.forEach((id, i) => { if (!intact.has(i)) harmless.delete(id); });
  // It can also be a part of a secret that a rule knows, such as `<id>/part`. With something else in its place, nobody would know that one again.
  const [all, left] = [countWords(renamed), countWords(known)];
  for (const id of harmless) if ((left.get(id) ?? 0) < (all.get(id) ?? 0)) harmless.delete(id);

  for (let round = 1; ; round++) {
    const sums = new Map<string, string>();
    const placed = new Set<string>();
    const rest = rewrite(id => {
      if (!harmless.has(id)) return undefined;
      const sum = checksum(id);
      sums.set(sum, id);
      placed.add(id);
      return sum;
    });
    const { text, found } = restore(await masker.mask(rest), sums);
    const missing = [...placed].filter(id => !found.has(id));
    if (missing.length === 0) return text.replace(marks, (name, i: string) => handles[Number(i)]?.name ?? name);
    // Something calls it a secret, as in `password: Optional`. Sito has to see the value itself to know.
    for (const id of round < MOST_ROUNDS ? missing : placed) harmless.delete(id);
  }
}

/** Masks a value, but not its handles. Rejects if the masker does, or if its answer is no JSON. */
export async function maskExceptHandles(value: unknown, masker: SecretMasker): Promise<unknown> {
  const json = JSON.stringify(value);
  const mark = freeName(json);
  const { text, fold } = unfold(json, mark);
  const masked = fold(await maskText(text, mark, masker));
  if (masked === json) return value;
  // The message of a syntax error quotes the text.
  const result = parse(masked) ?? parse(await masker.mask(json));
  if (result === undefined) throw new Error('hooks_unexpected_answer');
  return result;
}
