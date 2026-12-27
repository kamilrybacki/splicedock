import type { SecretMasker } from '../../contracts/outbound/secret-masker.js';
import type { ToolResult } from '../../contracts/outbound/tool-result.js';
import { maskExceptHandles } from './handles.js';
import { maskPatterns } from './secret-patterns.js';

/** What stands in for a secret. Short ones all look the same, so nobody can guess them from their name. */
const PLACEHOLDER = /\[secret(?:-[0-9a-f]{4})?\]/;
const EVERY_PLACEHOLDER = new RegExp(PLACEHOLDER, 'g');
const AT_PLACEHOLDER = new RegExp(PLACEHOLDER, 'y');

/** Calls `see` for every string in a value, keys included. */
function eachString(value: unknown, see: (text: string) => void): void {
  // A list instead of recursion: arguments can be nested as deeply as a client likes.
  const open = [value];
  while (open.length > 0) {
    const next = open.pop();
    if (typeof next === 'string') see(next);
    else if (Array.isArray(next)) for (const item of next) open.push(item);
    else if (next !== null && typeof next === 'object') for (const [key, item] of Object.entries(next)) open.push(key, item);
  }
}

/** How many fields and items a value has, on all levels. */
function countEntries(value: unknown): number {
  const open = [value];
  let count = 0;
  while (open.length > 0) {
    const next = open.pop();
    if (next === null || typeof next !== 'object') continue;
    for (const item of Object.values(next)) { open.push(item); count++; }
  }
  return count;
}

function countPlaceholders(value: unknown): number {
  let count = 0;
  eachString(value, text => { count += text.match(EVERY_PLACEHOLDER)?.length ?? 0; });
  return count;
}

/** Whether a value has a placeholder in it, which is never what the caller meant to send. */
export function hasPlaceholder(value: unknown): boolean {
  let found = false;
  eachString(value, text => { found ||= PLACEHOLDER.test(text); });
  return found;
}

function isJson(text: string): boolean {
  if (!/^\s*[{[]/.test(text)) return false;
  try { JSON.parse(text); return true; } catch { return false; }
}

/** In JSON, a masked number has no quotes around it: `{"password": [secret]}`. This adds them. */
function quotePlaceholders(json: string): string {
  let out = '';
  let inString = false;
  for (let at = 0; at < json.length; at++) {
    const char = json[at] ?? '';
    if (!inString) {
      AT_PLACEHOLDER.lastIndex = at;
      const placeholder = AT_PLACEHOLDER.exec(json)?.[0];
      if (placeholder !== undefined) {
        out += JSON.stringify(placeholder);
        at += placeholder.length - 1;
        continue;
      }
    }
    if (char === '"') inString = !inString;
    out += char;
    if (inString && char === '\\') out += json[++at] ?? '';
  }
  return out;
}

/** The masked value with the last corrections: known patterns, and JSON in a text stays JSON. */
function finish(before: unknown, after: unknown): unknown {
  if (typeof after === 'string') {
    const text = maskPatterns(after);
    return text !== before && typeof before === 'string' && isJson(before) && !isJson(text) ? quotePlaceholders(text) : text;
  }
  if (Array.isArray(after)) return after.map((item, i) => finish(Array.isArray(before) ? before[i] : undefined, item));
  if (after !== null && typeof after === 'object') {
    const old = (before ?? {}) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(after).map(([key, item]) => [maskPatterns(key), finish(old[key], item)]));
  }
  return after;
}

export interface MaskedResult {
  readonly result: ToolResult;
  /** How many placeholders are new in it, and at least 1 if anything has changed. */
  readonly masked: number;
}

/** Masks everything in a result that a model or a script gets to see. Null if it can't without losing a part of it. */
export async function maskResult(result: ToolResult, masker: SecretMasker): Promise<MaskedResult | null> {
  const seen = {
    content: result.content ?? [],
    ...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
  };
  const clean = finish(seen, await maskExceptHandles(seen, masker)) as typeof seen;
  if (JSON.stringify(clean) === JSON.stringify(seen)) return { result, masked: 0 };
  // Two keys of an object can be the same after masking. Then one of its fields is gone.
  if (countEntries(clean) !== countEntries(seen)) return null;
  return { result: { ...result, ...clean }, masked: Math.max(1, countPlaceholders(clean) - countPlaceholders(seen)) };
}

/** How many secrets a value would lose. */
export async function countSecrets(value: unknown, masker: SecretMasker): Promise<number> {
  return Math.max(0, countPlaceholders(await maskExceptHandles(value, masker)) - countPlaceholders(value));
}
