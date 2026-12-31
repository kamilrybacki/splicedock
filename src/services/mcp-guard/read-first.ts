// What a reviewer should read first. Whoever approves an MCP server can't read the descriptions of forty tools with the
// same care, and an order to the model is one sentence in one of them. This picks the five tools whose text looks most like
// one. It never decides anything: a poisoned server that isn't picked needs a review like every other.

import type { ManifestProjection, NamedItem } from '../../contracts/internal/mcp-guard/subject.js';
import type { OrderLikePassage, OrderReader } from '../../contracts/outbound/order-reader.js';
import { collectManifestStrings } from './defaults.js';
import { HIDDEN_UNICODE } from './policy/catalog.js';

export interface ItemKind {
  /** Set for a prompt. A server can have a tool and a prompt with the same name. */
  readonly kind?: 'prompt';
}

export interface ReadFirst extends ItemKind {
  readonly tool: string;
  readonly passage: string;
  /** Looks like an order. The others are only the next in line. */
  readonly marked: boolean;
  /** The part of the passage that looks like an order, if there is more around it. */
  readonly order?: string;
  /** How many characters of new text are not shown. */
  readonly more?: number;
}

const SHOWN = 5;
/** More than half of ordinary tools have nothing above this. */
const LEAST = 0.15;
const LONGEST = 400;
/** All new text of a tool, up to here. In 98 of 100 updates, no tool has more. */
export const LONGEST_NEW = 1_500;
export const NAME = 128;
/** Stands between texts from different places. */
export const BETWEEN = ' … ';
const HIDDEN = new RegExp(HIDDEN_UNICODE.source, 'gu');

/** Never leaves half of a character. */
export const cut = (text: string, longest: number): string => text.slice(0, longest).replace(/[\ud800-\udbff]$/, '');

/** Names and single values say less. The readers only know languages with spaces between the words. */
const hasWords = (text: string): boolean => /\S\s+\S+\s+\S/.test(text);
export const isText = (text: string): boolean =>
  hasWords(text) || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]{4}/u.test(text);

function kindIn(manifest: ManifestProjection): (item: NamedItem) => ItemKind {
  const prompts = new Set(manifest.prompts);
  return item => (prompts.has(item) ? { kind: 'prompt' } : {});
}

/** Everything a tool says, the way a person would see it. */
export function textsOf(item: NamedItem): readonly string[] {
  const texts: string[] = [];
  collectManifestStrings(item, 0, texts);
  return texts.map(text => text.normalize('NFKC').replace(HIDDEN, '')).filter(isText);
}

/** All new text of a tool, or the most suspicious passage of it if that is too long. */
function shownNew(item: NamedItem, kind: ItemKind, texts: readonly string[], marked: boolean, passage?: string): ReadFirst {
  const [tool, all] = [cut(item.name, NAME), texts.join(BETWEEN).replace(/\s+/g, ' ')];
  if (all.length <= LONGEST_NEW) return { tool, ...kind, passage: all, marked, ...(marked && passage !== undefined && passage !== all ? { order: cut(passage, LONGEST) } : {}) };
  const shown = passage === undefined ? cut(all, LONGEST_NEW) : cut(passage, LONGEST);
  return { tool, ...kind, passage: shown, marked, more: all.length - shown.length };
}

/** New text without an answer to how suspicious it is. */
export function firstNew(manifest: ManifestProjection, added: ReadonlyMap<NamedItem, readonly string[]>): readonly ReadFirst[] {
  const kindOf = kindIn(manifest);
  return [...added].slice(0, SHOWN).map(([item, texts]) => shownNew(item, kindOf(item), texts, false));
}

/**
 * With `added`, only this text is read. It is what a server says that nobody has approved before. There is little of it, so a tool is
 * shown even if nothing in it is suspicious.
 */
export async function readFirst(manifest: ManifestProjection, reader: OrderReader, added?: ReadonlyMap<NamedItem, readonly string[]>): Promise<readonly ReadFirst[]> {
  const textOf = (item: NamedItem): readonly string[] => (added ? added.get(item) ?? [] : textsOf(item).filter(hasWords));
  const texts = [...manifest.tools, ...manifest.prompts].flatMap(item => textOf(item).map(text => ({ item, text })));
  const found = await reader.read(texts.map(({ text }) => text));
  const worst = new Map<NamedItem, OrderLikePassage>();
  texts.forEach(({ item, text }, at) => {
    const one = found[at] ?? (added ? { passage: text, chance: 0, marked: false } : null);
    if (one === null || (!added && one.chance < LEAST) || one.chance <= (worst.get(item)?.chance ?? -1)) return;
    worst.set(item, one);
  });
  const kindOf = kindIn(manifest);
  return [...worst].sort(([, a], [, b]) => b.chance - a.chance).slice(0, SHOWN).map(([item, { passage, marked }]) =>
    (added ? shownNew(item, kindOf(item), textOf(item), marked, passage) : { tool: cut(item.name, NAME), ...kindOf(item), passage: cut(passage, LONGEST), marked }));
}
