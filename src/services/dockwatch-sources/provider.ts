// A generic FeedProvider driven by a validated SourceDefinition (ADR 0018).
// Fetching is injected (slice 2 owns the SSRF-guarded host fetcher); this file only chains
// fetch -> parse -> map -> classify -> aggregate and never logs feed content.

import type { FeedProvider, FeedRequest, FeedResult } from '../../contracts/outbound/dockwatch/provider.js';
import { LABELS, type Fetch, type Label, type SourceDefinition } from './definition.js';
import { sourceId } from './definition.js';
import { mapRow, type MappedRecord } from './map.js';
import { parseRows } from './parse.js';
import { aggregate, type AggregateRecord } from './aggregate.js';

export interface FetchSpec {
  readonly url: string;
  readonly secretRef?: string;
  readonly secretHeader?: string;
  readonly timeoutMs: number;
  readonly maxBytes: number;
}

export interface CustomSourceProviderOptions {
  readonly definition: SourceDefinition;
  readonly fetchText: (spec: FetchSpec, signal?: AbortSignal) => Promise<string>;
  readonly classify?: (record: MappedRecord) => Promise<Label> | Label;
}

const LABEL_SET: ReadonlySet<string> = new Set(LABELS);

function asLabel(value: unknown): Label {
  return typeof value === 'string' && LABEL_SET.has(value) ? (value as Label) : 'unknown';
}

function toFetchSpec(fetch: Fetch): FetchSpec {
  const base = {
    url: fetch.url,
    secretHeader: fetch.secretHeader,
    timeoutMs: fetch.timeoutMs,
    maxBytes: fetch.maxBytes,
  };
  return fetch.secretRef === undefined ? base : { ...base, secretRef: fetch.secretRef };
}

/** The real URL with the query string and fragment removed; a credential never lives in the path. */
function urlTemplate(fetch: Fetch): string {
  const url = new URL(fetch.url);
  url.search = '';
  url.hash = '';
  return url.toString();
}

export function createCustomSourceProvider(opts: CustomSourceProviderOptions): FeedProvider {
  const { definition, fetchText, classify } = opts;

  const label = async (record: MappedRecord): Promise<Label> => {
    if (classify === undefined) return definition.defaultLabel;
    try {
      return asLabel(await classify(record));
    } catch {
      return 'unknown';
    }
  };

  return {
    source: sourceId(definition),
    async fetchFeed(req: FeedRequest): Promise<FeedResult> {
      const body = await fetchText(toFetchSpec(definition.fetch), req.signal);
      const parsed = parseRows(definition.parser, body);
      const labelled: AggregateRecord[] = [];
      for (const row of parsed.rows) {
        const record = mapRow(definition.mapping, row);
        if (record === null) continue;
        labelled.push({ kind: record.kind, value: record.value, label: await label(record) });
      }
      return {
        indicators: aggregate(labelled),
        assertions: [],
        retractedAdvisories: [],
        nextCursor: null,
        full: true,
        urlTemplate: urlTemplate(definition.fetch),
      };
    },
  };
}
