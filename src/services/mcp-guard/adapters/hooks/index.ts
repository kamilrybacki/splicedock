// Functions written in Rust, from the folder `hooks`: sito, which masks secrets, two readers that know orders to a model from
// descriptions, a small neural network and a language model, and another network that says which tools change something. They are
// compiled to WebAssembly and run in threads of their own. So a long text doesn't keep the gateway from answering, one that takes too
// long can be stopped, and none can reach anything on this machine.

import { fileURLToPath } from 'node:url';
import type { ChangeReader, DescribedTool } from '../../../../contracts/outbound/change-reader.js';
import type { OrderLikePassage, OrderReader } from '../../../../contracts/outbound/order-reader.js';
import type { SecretMasker } from '../../../../contracts/outbound/secret-masker.js';
import { createThread, inFolder } from './thread.js';

/** A result of 1 MiB, the most the guard accepts, takes about 75 ms. */
const TIMEOUT_MS = 5_000;
/** The language model reads this many passages of a server, those that the network finds most suspicious. */
const MOST_READ = 40;
/** A slow machine doesn't get through all of them. What is left keeps the answer of the network. */
const READING_MS = 8_000;
/** Eighty pieces of words is all that the language model reads of a passage. */
const LONGEST = 4_000;

export interface HooksOptions {
  /** Tests point these to something else. */
  readonly worker?: URL;
  readonly module?: URL;
  readonly model?: URL;
  readonly timeoutMs?: number;
  readonly readingMs?: number;
  /** Names and beginnings that always stand for a secret, one per line: https://kamilrybacki.github.io/sito/always.html */
  readonly names?: string;
  /** Values of variables that are called like a secret are masked wherever they stand. */
  readonly variables?: Readonly<Record<string, string | undefined>>;
  /** Called with the reason when passages were picked without the language model. */
  readonly onWithoutModel?: (reason: string) => void;
}

export interface Hooks extends SecretMasker, OrderReader, ChangeReader {
  /** Returns what is wrong with the list of names, or an empty text. Rejects if the functions can't be used on this machine. */
  check(): Promise<string>;
  close(): void;
}

interface Passage extends OrderLikePassage {
  /** Which text it is from. */
  readonly text: number;
  /** No order, by a law that is proven for the network. */
  readonly plain: boolean;
}

/** A line that the module writes: how much it looks like an order, `marked`, `shown` or `plain`, and maybe the passage. */
const fields = (line: string) => {
  const [chance, state, passage] = line.split('\t');
  return { chance: Number(chance), marked: state === 'marked', plain: state === 'plain', passage: passage ?? '' };
};

/** One line for each tool, with four cells. */
const asLine = ({ name, text, parameters, admits }: DescribedTool): string =>
  [admits ? 'yes' : '', name, parameters.map(key => key.replace(/\s+/g, '_')).join(' '), text].map(cell => cell.replace(/\s+/g, ' ')).join('\t');

/** What the language model knows are small letters without accents, and every sign is a word of its own. */
const asWords = (text: string): string => text.slice(0, LONGEST).normalize('NFD').replace(/[\p{Mn}\p{C}]/gu, '').toLowerCase()
  .replace(/[\p{P}$+<=>^`|~\p{Script=Han}]/gu, ' $& ');

export function createHooks(options: HooksOptions = {}): Hooks {
  const places = { ...(options.worker ? { worker: options.worker } : {}), ...(options.module ? { module: options.module } : {}) };
  const hooks = createThread({
    ...places, timeoutMs: options.timeoutMs ?? TIMEOUT_MS,
    data: () => ({
      names: options.names ?? '',
      variables: Object.entries(options.variables ?? process.env).map(([name, value]) => `${name}=${value ?? ''}\0`).join(''),
    }),
  });
  // A thread of its own, so that a review never holds up the masking of a result.
  const readingMs = options.readingMs ?? READING_MS;
  const model = createThread({
    ...places, timeoutMs: readingMs + (options.timeoutMs ?? TIMEOUT_MS),
    data: () => ({ model: options.model === undefined ? inFolder('meaning.bin') : fileURLToPath(options.model) }),
  });

  /** The same passages, with a better answer for the most suspicious ones. */
  async function readAgain(passages: readonly Passage[]): Promise<readonly Passage[]> {
    const first = passages.filter(one => !one.plain).sort((a, b) => b.chance - a.chance).slice(0, MOST_READ);
    if (first.length === 0) return passages;
    try {
      const answers = await model.run('meaning', first.map(one => `${one.chance}\t${asWords(one.passage)}`), Date.now() + readingMs);
      const better = new Map(first.flatMap((one, at) => (answers[at] ? [[one, fields(answers[at])]] as const : [])));
      if (better.size < first.length) options.onWithoutModel?.('slow');
      return passages.map(one => { const { chance, marked } = better.get(one) ?? one; return { ...one, chance, marked }; });
    } catch (error) {
      options.onWithoutModel?.(error instanceof Error ? error.message : 'unknown');
      return passages;
    } finally {
      // It takes 90 MB, and reviews are rare.
      model.rest();
    }
  }

  return {
    async check() { return (await hooks.run('check', []))[0] ?? ''; },
    mask: async json => (await hooks.run('mask', [json]))[0] ?? '',
    maskKnown: async json => (await hooks.run('rules', [json]))[0] ?? '',
    async read(texts) {
      const answers = await hooks.run('orders', texts);
      const passages = await readAgain(answers.flatMap((answer, text) => (answer === '' ? [] : answer.split('\n').map(line => ({ ...fields(line), text })))));
      const worst: (OrderLikePassage | null)[] = texts.map(() => null);
      for (const { text, passage, chance, marked } of passages) {
        if (chance > (worst[text]?.chance ?? -1)) worst[text] = { passage, chance, marked };
      }
      return worst;
    },
    async effects(tools) {
      if (tools.length === 0) return [];
      const lines = (await hooks.run('changes', [tools.map(asLine).join('\n')]))[0]?.split('\n') ?? [];
      if (lines.length !== tools.length) throw new Error('hooks_failed');
      return lines.map(line => {
        const [chance, state] = line.split('\t');
        return { chance: Number(chance), changes: state !== 'reads', surely: state === 'surely' };
      });
    },
    close() {
      hooks.stop('hooks_closed');
      model.stop('hooks_closed');
    },
  };
}
