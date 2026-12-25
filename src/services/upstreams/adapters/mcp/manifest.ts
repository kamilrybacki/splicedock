// Collects the client-visible manifest of a remote MCP server: every page of
// tools (and, for the guard, prompts when declared), with title, annotations,
// outputSchema and _meta preserved, as plain JSON.

import type { JsonValue, ManifestProjection, NamedItem } from '../../../../contracts/internal/mcp-guard/subject.js';

interface Page<K extends string> { readonly nextCursor?: string; readonly [k: string]: unknown; readonly _k?: K }
type Lister = (params?: { cursor?: string }) => Promise<Page<string>>;

export interface ManifestSource {
  readonly listTools: Lister;
  readonly listPrompts?: Lister;
  readonly hasPrompts: boolean;
  readonly maxPages?: number;
}

/** Longest list that is read: a server can page without end. */
export const DEFAULT_MAX_PAGES = 50;

/** Reads every page. `endless` says why the reading stopped when the server did not end the list. */
async function readPages(list: Lister, key: 'tools' | 'prompts', maxPages: number): Promise<{ items: NamedItem[]; endless?: string }> {
  const items: NamedItem[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const res = await list(cursor === undefined ? undefined : { cursor });
    const found = res[key];
    if (!Array.isArray(found)) throw new Error(`manifest: ${key} page is not a list`);
    for (const item of found) items.push(toNamed(item, key));
    const next = res.nextCursor;
    if (!next) return { items };
    if (seen.has(next)) return { items, endless: 'pagination cursor repeated' };
    seen.add(next);
    cursor = next;
  }
  return { items, endless: `exceeds ${maxPages} pages` };
}

/** The guard judges a complete manifest or none. */
async function drain(list: Lister, key: 'tools' | 'prompts', maxPages: number): Promise<NamedItem[]> {
  const { items, endless } = await readPages(list, key, maxPages);
  if (endless !== undefined) throw new Error(`manifest: ${key} ${endless}`);
  return items;
}

/** Every tool of a server that is not guarded. A list without an end is cut, not refused. */
export async function listAllTools(list: Lister, maxPages = DEFAULT_MAX_PAGES): Promise<NamedItem[]> {
  return (await readPages(list, 'tools', maxPages)).items;
}

function toNamed(item: unknown, what: string): NamedItem {
  const json = JSON.parse(JSON.stringify(item)) as JsonValue;
  if (json === null || typeof json !== 'object' || Array.isArray(json) || typeof (json as { name?: unknown }).name !== 'string') {
    throw new Error(`manifest: ${what} entry without a name`);
  }
  return json as NamedItem;
}

export async function collectManifest(src: ManifestSource): Promise<ManifestProjection> {
  const max = src.maxPages ?? DEFAULT_MAX_PAGES;
  const tools = await drain(src.listTools, 'tools', max);
  const prompts = src.hasPrompts && src.listPrompts ? await drain(src.listPrompts, 'prompts', max) : [];
  return { tools, prompts };
}
