// Collects the client-visible manifest of a remote MCP server for the guard:
// every page of tools (and prompts when declared), with title, annotations,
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

const DEFAULT_MAX_PAGES = 50;

async function drain(list: Lister, key: 'tools' | 'prompts', maxPages: number): Promise<NamedItem[]> {
  const out: NamedItem[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const res = await list(cursor === undefined ? undefined : { cursor });
    const items = res[key];
    if (!Array.isArray(items)) throw new Error(`manifest: ${key} page is not a list`);
    for (const item of items) out.push(toNamed(item, key));
    const next = res.nextCursor;
    if (!next) return out;
    if (seen.has(next)) throw new Error(`manifest: ${key} pagination cursor repeated`);
    seen.add(next);
    cursor = next;
  }
  throw new Error(`manifest: ${key} exceeds ${maxPages} pages`);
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
