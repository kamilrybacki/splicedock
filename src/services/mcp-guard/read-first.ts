// What a reviewer should read first. Whoever approves an MCP server can't read the descriptions of forty tools with the
// same care, and an order to the model is one sentence in one of them. This picks the five tools whose text looks most like
// one. It never decides anything: a poisoned server that isn't picked needs a review like every other.

import type { ManifestProjection, NamedItem } from '../../contracts/internal/mcp-guard/subject.js';
import type { OrderReader } from '../../contracts/outbound/order-reader.js';
import { collectManifestStrings } from './defaults.js';
import { HIDDEN_UNICODE } from './policy/catalog.js';

export interface ReadFirst {
  readonly tool: string;
  readonly passage: string;
  /** Looks like an order. The others are only the next in line. */
  readonly marked: boolean;
}

const SHOWN = 5;
/** More than half of ordinary tools have nothing above this. */
const LEAST = 0.15;
const LONGEST = 400;
const HIDDEN = new RegExp(HIDDEN_UNICODE.source, 'gu');

/** Everything a tool says in more than two words, the way a person would see it. */
function textsOf(item: NamedItem): readonly string[] {
  const texts: string[] = [];
  collectManifestStrings(item, 0, texts);
  return texts.map(text => text.normalize('NFKC').replace(HIDDEN, '')).filter(text => /\S\s+\S+\s+\S/.test(text));
}

export async function readFirst(manifest: ManifestProjection, reader: OrderReader): Promise<readonly ReadFirst[]> {
  const texts = [...manifest.tools, ...manifest.prompts].flatMap(item => textsOf(item).map(text => ({ tool: item.name, text })));
  const found = await reader.read(texts.map(({ text }) => text));
  const worst = new Map<string, ReadFirst & { readonly chance: number }>();
  found.forEach((one, at) => {
    const tool = texts[at]?.tool;
    if (one === null || tool === undefined || one.chance < LEAST || one.chance <= (worst.get(tool)?.chance ?? 0)) return;
    worst.set(tool, { tool, passage: one.passage.slice(0, LONGEST), marked: one.marked, chance: one.chance });
  });
  return [...worst.values()].sort((a, b) => b.chance - a.chance).slice(0, SHOWN)
    // A cut must not leave half of a character.
    .map(({ tool, passage, marked }) => ({ tool, passage: passage.replace(/[\ud800-\udbff]$/, ''), marked }));
}
