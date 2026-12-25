// A generic FeedProvider driven by a validated SourceDefinition (ADR 0018).
// Fetching is injected (slice 2 owns the SSRF-guarded host fetcher); this file only chains
// fetch -> parse -> map -> classify -> aggregate and never logs feed content.

import type { FeedProvider, FeedRequest, FeedResult } from '../../contracts/outbound/dockwatch/provider.js';
import { LABELS, type Fetch, type FetchSignature, type Label, type SourceDefinition } from './definition.js';
import { sourceId } from './definition.js';
import { mapRow, normalizeHost, normalizePackage, type MappedRecord } from './map.js';
import { parseRows } from './parse.js';
import { aggregate, type AggregateRecord } from './aggregate.js';
import { SandboxBrokenError } from './processor-results.js';

export interface FetchSpec {
  readonly url: string;
  readonly secretRef?: string;
  readonly secretHeader?: string;
  readonly signature?: FetchSignature;
  readonly timeoutMs: number;
  readonly maxBytes: number;
}

export interface OsintCandidate {
  readonly kind: 'host' | 'package';
  readonly value: string;
  readonly label: Label;
}

export interface CustomSourceProviderOptions {
  readonly definition: SourceDefinition;
  readonly fetchText: (spec: FetchSpec, signal?: AbortSignal) => Promise<string>;
  readonly classify?: (record: MappedRecord) => Promise<Label> | Label;
  readonly process?: (row: unknown) => Promise<readonly OsintCandidate[]> | readonly OsintCandidate[];
}

const LABEL_SET: ReadonlySet<string> = new Set(LABELS);

function asLabel(value: unknown): Label {
  return typeof value === 'string' && LABEL_SET.has(value) ? (value as Label) : 'unknown';
}

function toFetchSpec(fetch: Fetch): FetchSpec {
  return {
    url: fetch.url,
    secretHeader: fetch.secretHeader,
    timeoutMs: fetch.timeoutMs,
    maxBytes: fetch.maxBytes,
    ...(fetch.secretRef !== undefined ? { secretRef: fetch.secretRef } : {}),
    ...(fetch.signature !== undefined ? { signature: fetch.signature } : {}),
  };
}

/** The real URL with the query string and fragment removed; a credential never lives in the path. */
function urlTemplate(fetch: Fetch): string {
  const url = new URL(fetch.url);
  url.search = '';
  url.hash = '';
  return url.toString();
}

export function createCustomSourceProvider(opts: CustomSourceProviderOptions): FeedProvider {
  const { definition, fetchText, classify, process } = opts;

  const label = async (record: MappedRecord): Promise<Label> => {
    if (classify === undefined) return definition.defaultLabel;
    try {
      return asLabel(await classify(record));
    } catch (error) {
      if (error instanceof SandboxBrokenError) throw error;
      return 'unknown';
    }
  };

  return {
    source: sourceId(definition),
    ...(definition.fetch.maxVanishFraction !== undefined
      ? { maxVanishFraction: definition.fetch.maxVanishFraction }
      : {}),
    async fetchFeed(req: FeedRequest): Promise<FeedResult> {
      const body = await fetchText(toFetchSpec(definition.fetch), req.signal);
      const parsed = parseRows(definition.parser, body);
      const labelled: AggregateRecord[] = [];
      if (process !== undefined) {
        for (const row of parsed.rows) {
          let candidates: readonly OsintCandidate[];
          try {
            candidates = await process(row);
          } catch (error) {
            if (error instanceof SandboxBrokenError) throw error;
            continue;
          }
          for (const c of candidates) {
            const value = c.kind === 'host' ? normalizeHost(c.value) : normalizePackage(c.value);
            if (value === null) continue;
            labelled.push({ kind: c.kind, value, label: asLabel(c.label) });
          }
        }
      } else if (definition.mapping !== undefined) {
        for (const row of parsed.rows) {
          const record = mapRow(definition.mapping, row);
          if (record === null) continue;
          labelled.push({ kind: record.kind, value: record.value, label: await label(record) });
        }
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
