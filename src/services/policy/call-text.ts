/** How the approval pages write a held call: a person must see exactly what would run. */
import { ARGS_POLICY_RULE } from './args/preview.js';

/** Characters without a visible form of their own: controls, format characters, blanks and every space but
 *  the ordinary one. Line breaks and tabs stay. */
const UNSEEN = String.raw`((?![\n\t ])[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800\ufffc\u{1d159}])`;
const EVERY_UNSEEN = new RegExp(UNSEEN, 'gv');
/** An emoji can have some of them inside and stays whole. */
const UNSEEN_OR_EMOJI = new RegExp(String.raw`\p{RGI_Emoji}|${UNSEEN}`, 'gv');
/** It takes long to tell emoji apart, and the gateway answers nobody meanwhile. */
const MAX_TEXT_WITH_EMOJI = 50_000;
/** Scripts with letters that look just like Latin ones. */
const LOOKALIKE = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}\p{Script=Coptic}\p{Script=Lisu}]/gu;

const written = (chars: string): string =>
  chars.split('').map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');

/** Writes what a person cannot see, and letters of another alphabet inside a Latin word, as `\uXXXX`. JSON
 *  and JavaScript do the same. */
export function showExactly(text: string): string {
  const words = text.replace(/\r\n/g, '\n')
    .replace(/[\p{L}\p{M}]+/gu, word => (/[A-Za-z]/.test(word) ? word.replace(LOOKALIKE, written) : word));
  return words.length > MAX_TEXT_WITH_EMOJI
    ? words.replace(EVERY_UNSEEN, written)
    : words.replace(UNSEEN_OR_EMOJI, (match, unseen: string | undefined) => (unseen === undefined ? match : written(unseen)));
}

/** An argument that is empty or has a space, a quote or a backslash in it is written as a JSON string, so
 *  one argument never looks like two. */
const quoted = (arg: string): string => (/^$|[\s"\\]/.test(arg) ? JSON.stringify(arg) : arg);
const line = (rule: string, argv: readonly string[]): string => (rule === ARGS_POLICY_RULE ? argv : argv.map(quoted)).join(' ');

/** The directory of a call, written like one of its arguments. */
export const directoryText = (path: string): string => showExactly(quoted(path));

/** A held call on one line, from `displayArgv`. */
export const commandText = (rule: string, argv: readonly string[]): string => showExactly(line(rule, argv));

/** Its first `max` characters, for a list. It cuts first, so a long call takes no longer than a short one. */
export function commandStart(rule: string, argv: readonly string[], max: number): string {
  const start = line(rule, argv.slice(0, max).map(arg => arg.slice(0, max + 1)));
  const text = showExactly(start.slice(0, max + 1));
  return start.length > max || text.length > max ? `${text.slice(0, max)}…` : text;
}

/** An argument in quotes, which may lack its closing one, or a gap. A quote always matches, so the time
 *  stays proportional to the length. */
const PART = /("(?:[^"\\]|\\[^])*(?:"|\\?$)|\s+)/;
/** The arguments of a command text and the gaps between them. */
export const commandParts = (text: string): string[] => text.split(PART);

/** Hebrew, Arabic and the other scripts that run from right to left. */
const RTL = String.raw`\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}`;
const RTL_TEXT = new RegExp(`[${RTL}](?:[ ${RTL}]*[${RTL}])?`, 'gu');
/** Next to such text a browser also moves the numbers, signs and arguments around it. In an element of its
 *  own it moves nothing else. Takes the escaped HTML of one part. */
export const isolateRtl = (html: string): string => html.replace(RTL_TEXT, '<bdi>$&</bdi>');
/** The HTML of a text that one of the functions above wrote. */
export const callHtml = (text: string, escape: (part: string) => string): string =>
  commandParts(text).map(part => isolateRtl(escape(part))).join('');
