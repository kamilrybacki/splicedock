// What is new in an MCP server since somebody approved it. An update changes two tools out of thirty, as a rule. A reviewer who has
// approved all thirty before should read these two, and not search for them.

import type { JsonValue, ManifestProjection, NamedItem } from '../../contracts/internal/mcp-guard/subject.js';
import { canonicalize } from './canonical.js';
import { BETWEEN, LONGEST_NEW, NAME, cut, isText, textsOf, type ItemKind, type ReadFirst } from './read-first.js';

export interface Change extends ItemKind {
  readonly tool: string;
  readonly state: 'new' | 'changed' | 'removed';
  /** What is different about a changed one, such as `description`, `new parameter path` or `parameter limit.maximum: 100 (was 50)`. */
  readonly parts?: readonly string[];
  /** What a changed one said before and says no more. */
  readonly gone?: string;
}

export interface Changes {
  /** When the version that this one is compared with was approved. */
  readonly since: number;
  readonly added: number;
  readonly changed: number;
  readonly removed: number;
  /** How many have text that nobody has approved. */
  readonly withText: number;
  /** Nothing could say how suspicious the new text is. */
  readonly unread?: boolean;
  /** Up to twenty of them. Those with a passage to read come first. */
  readonly tools: readonly Change[];
}

/** The text that is new, for each tool and prompt that has any. */
export type NewText = ReadonlyMap<NamedItem, readonly string[]>;

export interface Comparison {
  readonly tools: readonly Change[];
  readonly text: NewText;
}

const LISTED = 20;
const PARTS = 6;
const VALUE = 100;
/** The description of a field in an object in a list is seven levels down. */
const DEPTH = 8;

type Fields = { readonly [key: string]: JsonValue };
const hasFields = (value: JsonValue | undefined): value is Fields => value !== null && typeof value === 'object' && !Array.isArray(value);
const itemsOf = (manifest: ManifestProjection): readonly NamedItem[] => [...manifest.tools, ...manifest.prompts];

/** Sentences and lines. A description that got one more sentence has one new piece. */
const piecesOf = (text: string): readonly string[] =>
  text.split(/\n|(?<=[.!?])\s|(?<=[。！？])/u).map(piece => piece.replace(/\s+/g, ' ').trim()).filter(piece => piece !== '');

/** The pieces of a text that aren't known yet. Neighbours stay together, because an order can take more than one sentence. */
function unknownParts(text: string, known: ReadonlySet<string>): readonly string[] {
  const parts: string[] = [];
  let open = false;
  for (const piece of piecesOf(text)) {
    if (known.has(piece)) { open = false; continue; }
    if (open) parts[parts.length - 1] += ` ${piece}`;
    else parts.push(piece);
    open = true;
  }
  return parts;
}

const allPieces = (items: readonly NamedItem[]): ReadonlySet<string> => new Set(items.flatMap(textsOf).flatMap(piecesOf));

const shorten = (text: string, longest: number): string => (text.length <= longest ? text : `${cut(text, longest)}…`);

/** A value as it is written, unless it is a text. Then it is among the new text anyway. */
const written = (value: JsonValue | undefined): string => {
  const text = value === undefined ? '' : canonicalize(value);
  return isText(text) ? '' : shorten(text, VALUE);
};

/** Writes down what is different between two values, as the path to it. Stops when there is more than a review shows. */
function findDifferences(path: string, was: JsonValue | undefined, is: JsonValue | undefined, depth: number, found: string[]): void {
  if (found.length > PARTS || (was !== undefined && is !== undefined && canonicalize(was) === canonicalize(is))) return;
  if (hasFields(was) && hasFields(is) && depth < DEPTH) {
    const own = (fields: Fields, key: string): JsonValue | undefined => (Object.hasOwn(fields, key) ? fields[key] : undefined);
    for (const key of new Set([...Object.keys(was), ...Object.keys(is)])) {
      const inner = path === '' ? key : path === 'inputSchema.properties' ? `parameter ${key}` : `${path}.${key}`;
      findDifferences(cut(inner, NAME), own(was, key), own(is, key), depth + 1, found);
    }
  } else if (is === undefined) {
    found.push(`${path} removed`);
  } else {
    const [now, before] = [written(is), written(was)];
    found.push(`${was === undefined ? 'new ' : ''}${path}${now && `: ${now}`}${now && before && ` (was ${before})`}`);
  }
}

function partsOf(before: NamedItem, after: NamedItem): readonly string[] {
  const found: string[] = [];
  findDifferences('', before, after, 0, found);
  return found.length > PARTS ? [...found.slice(0, PARTS), '…'] : found;
}

/** What is different, and the text that nobody has approved. A sentence that another tool of the server had is not new. */
export function compareManifests(approved: ManifestProjection, current: ManifestProjection): Comparison {
  const [before, after] = [itemsOf(approved), itemsOf(current)];
  const [known, still] = [allPieces(before), allPieces(after)];
  const tools: Change[] = [];
  const text = new Map<NamedItem, readonly string[]>();
  const compare = (old: readonly NamedItem[], now: readonly NamedItem[], kind: ItemKind): void => {
    const byName = new Map(old.map(item => [item.name, item]));
    for (const item of now) {
      const was = byName.get(item.name);
      byName.delete(item.name);
      const parts = was && partsOf(was, item);
      if (parts?.length === 0) continue;
      const gone = was ? textsOf(was).flatMap(one => unknownParts(one, still)).join(BETWEEN) : '';
      tools.push({ tool: cut(item.name, NAME), ...kind, state: was ? 'changed' : 'new', ...(parts ? { parts } : {}), ...(gone ? { gone: shorten(gone, LONGEST_NEW) } : {}) });
      const added = textsOf(item).flatMap(one => unknownParts(one, known));
      if (added.length > 0) text.set(item, added);
    }
    for (const name of byName.keys()) tools.push({ tool: cut(name, NAME), ...kind, state: 'removed' });
  };
  compare(approved.tools, current.tools, {});
  compare(approved.prompts, current.prompts, { kind: 'prompt' });
  return { tools, text };
}

/** What a review keeps of it. A server can have thousands of tools. `first` is null if there was no reader. */
export function shownChanges(since: number, { tools, text }: Comparison, first: readonly ReadFirst[] | null): Changes {
  const count = (state: Change['state']): number => tools.filter(one => one.state === state).length;
  // A tool and a prompt can have the same name.
  const keyOf = ({ tool, kind }: Change | ReadFirst): string => `${kind ?? 'tool'} ${tool}`;
  const read = new Set(first?.map(keyOf));
  return {
    since, added: count('new'), changed: count('changed'), removed: count('removed'), withText: text.size, ...(first === null && text.size > 0 ? { unread: true } : {}),
    tools: [...tools.filter(one => read.has(keyOf(one))), ...tools.filter(one => !read.has(keyOf(one)))].slice(0, LISTED),
  };
}
