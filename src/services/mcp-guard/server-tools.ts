// Which tools of an MCP server change something, and whether it returns text that others have written (ADR 0024). A small network
// proposes an answer to the first question, and nobody but a person knows the second one. In doubt a tool changes something.

import type { ManifestProjection, NamedItem } from '../../contracts/internal/mcp-guard/subject.js';
import type { ChangeReader, DescribedTool, ToolEffect } from '../../contracts/outbound/change-reader.js';
import type { KnownServer, KnownTool, OutsideTextRepository } from '../../contracts/outbound/outside-text.js';
import { canonicalize } from './canonical.js';
import { sha256Hex } from './digest.js';

export interface SeenServer {
  readonly subjectKey: string;
  readonly subjectDigest: string;
  readonly address: string;
  readonly manifest: ManifestProjection;
}

/** What a person says about a server. */
export interface Answers {
  readonly subjectKey: string;
  /** The version that the person has seen. */
  readonly subjectDigest: string;
  /** All tools that change something. The others only read. Without this, nothing is said about the tools. */
  readonly changing?: readonly string[];
  readonly outsideText?: boolean | null;
  readonly by: string;
}

export type AnswerOutcome = 'saved' | 'stale' | 'unknown-tool' | 'not-found';

export interface ServerTools {
  /** Looks at the tools that are new or have changed. Returns whether this is the first time that the server is seen. */
  observe(server: SeenServer): Promise<boolean>;
  /** A person has approved this version of the server, and with it what the review says about its tools. */
  approve(subjectKey: string, subjectDigest: string, by: string): Promise<void>;
  answer(answers: Answers): Promise<AnswerOutcome>;
  get(subjectKey: string): Promise<KnownServer | null>;
  list(): Promise<readonly KnownServer[]>;
}

export interface ServerToolsDeps {
  readonly repo: OutsideTextRepository;
  readonly reader?: ChangeReader;
  readonly now?: () => number;
  /** Called with the reason when nothing could look at the tools. */
  readonly onUnread?: (reason: string) => void;
}

/** Whatever is not among these counts as a change. No server needs more, and the list is read at each call that could have to wait. */
const MOST_TOOLS = 2_000;
const LONGEST_NAME = 200;
/** The network reads 80 words and 30 parameters. */
const LONGEST_TEXT = 4_000;
const MOST_PARAMETERS = 30;
/** Somebody else can write at the same time, but not again and again. */
const TRIES = 5;

type Fields = Readonly<Record<string, unknown>>;
const fieldsOf = (value: unknown): Fields => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {});

function saysOf(item: NamedItem): KnownTool['says'] {
  const { readOnlyHint } = fieldsOf(item['annotations']);
  return typeof readOnlyHint === 'boolean' ? (readOnlyHint ? 'reads' : 'changes') : undefined;
}

const describe = (item: NamedItem): DescribedTool => ({
  name: item.name,
  text: typeof item['description'] === 'string' ? item['description'].slice(0, LONGEST_TEXT) : '',
  parameters: Object.keys(fieldsOf(fieldsOf(item['inputSchema'])['properties'])).slice(0, MOST_PARAMETERS),
  admits: saysOf(item) === 'changes',
});

/** What a review and its request say about the tools of a server. */
export function summaryOf({ tools, outsideText }: Pick<KnownServer, 'tools' | 'outsideText'>): string {
  const changing = tools.filter(({ changes }) => changes).length;
  const outside = outsideText === null ? 'Nobody has said yet whether it returns text that others have written' : `It returns ${outsideText ? '' : 'no '}text that others have written`;
  return `${changing} of ${tools.length} tools ${changing === 1 ? 'changes' : 'change'} something. ${outside}`;
}

/** Says that it only reads, and looks very much like a change. */
export const isContradiction = ({ says, changes, surely }: KnownTool): boolean => says === 'reads' && changes && surely === true;

export function createServerTools({ repo, reader, now = Date.now, onUnread }: ServerToolsDeps): ServerTools {
  async function effectsOf(items: readonly NamedItem[]): Promise<readonly (ToolEffect | undefined)[]> {
    if (items.length === 0 || reader === undefined) return [];
    try { return await reader.effects(items.map(describe)); } catch (error) {
      onUnread?.(error instanceof Error ? error.message : 'unknown');
      return [];
    }
  }

  async function look(manifest: ManifestProjection, known: readonly KnownTool[]): Promise<readonly KnownTool[]> {
    const before = new Map(known.map(tool => [tool.name, tool]));
    const items = manifest.tools.filter(({ name }) => name.length <= LONGEST_NAME).slice(0, MOST_TOOLS).map(item => ({ item, digest: sha256Hex(canonicalize(item)).slice(0, 16) }));
    const same = ({ item, digest }: (typeof items)[number]): KnownTool | undefined => {
      const was = before.get(item.name);
      return was?.digest === digest && (was.approved || was.chance !== undefined) ? was : undefined;
    };
    const fresh = items.filter(one => same(one) === undefined);
    const effects = await effectsOf(fresh.map(({ item }) => item));
    const answers = new Map(fresh.map(({ item, digest }, at): [string, KnownTool] => {
      const [effect, was, says] = [effects[at], before.get(item.name), saysOf(item)];
      // What a person has called a change stays one, also if the network would overlook it.
      const changes = (effect?.changes ?? true) || (was?.approved === true && was.changes);
      return [item.name, { name: item.name, digest, changes, approved: false, ...(effect ? { chance: Math.round(effect.chance * 1000) / 1000 } : {}), ...(effect?.surely ? { surely: true } : {}), ...(says ? { says } : {}) }];
    }));
    return items.map(one => same(one) ?? answers.get(one.item.name)!);
  }

  /** Writes what `change` makes of a server, again if somebody else was faster. */
  async function write<T>(subjectKey: string, change: (server: KnownServer | null) => Promise<{ readonly next?: Omit<KnownServer, 'revision' | 'subjectKey'>; readonly result: T }>): Promise<T> {
    for (let left = TRIES; ; left--) {
      const server = await repo.server(subjectKey);
      const { next, result } = await change(server);
      if (next === undefined || await repo.saveServer({ ...next, subjectKey, revision: server?.revision ?? 0 })) return result;
      if (left === 1) throw new Error('the tools of a server were changed too often at the same time');
    }
  }

  return {
    observe: ({ subjectKey, subjectDigest, address, manifest }) => write(subjectKey, async server => {
      // Another address is another server, and nobody has said anything about it.
      const known = server?.address === address ? server : null;
      const result = server === null;
      if (known?.subjectDigest === subjectDigest && known.tools.every(({ approved, chance }) => approved || chance !== undefined)) return { result };
      const tools = await look(manifest, known?.tools ?? []);
      if (known?.subjectDigest === subjectDigest && canonicalize(tools) === canonicalize(known.tools)) return { result };
      return { result, next: { subjectDigest, address, tools, outsideText: known?.outsideText ?? null, updatedBy: known?.updatedBy ?? null, updatedAt: known?.updatedAt ?? now() } };
    }),

    approve: (subjectKey, subjectDigest, by) => write(subjectKey, async server => (server?.subjectDigest === subjectDigest
      ? { result: undefined, next: { ...server, updatedBy: by, updatedAt: now(), tools: server.tools.map(tool => ({ ...tool, approved: true })) } }
      : { result: undefined })),

    answer: ({ subjectKey, subjectDigest, changing, outsideText, by }) => write<AnswerOutcome>(subjectKey, async server => {
      if (server === null) return { result: 'not-found' };
      if (server.subjectDigest !== subjectDigest) return { result: 'stale' };
      const names = changing && new Set(changing);
      if (names && [...names].some(name => !server.tools.some(tool => tool.name === name))) return { result: 'unknown-tool' };
      const tools = names ? server.tools.map(tool => ({ ...tool, changes: names.has(tool.name), approved: true })) : server.tools;
      return { result: 'saved', next: { ...server, tools, outsideText: outsideText === undefined ? server.outsideText : outsideText, updatedBy: by, updatedAt: now() } };
    }),

    get: subjectKey => repo.server(subjectKey),
    list: () => repo.servers(),
  };
}
