// CERT.pl "Lista ostrzeżeń" (hole.cert.pl) malicious-domain registry, keyless.
// <base>/domains/v2/domains.json is a JSON array of
// {RegisterPositionId, DomainAddress, InsertDate, DeleteDate|null}. Entries with a
// non-null DeleteDate have been removed from the register and are NOT indicators.
// The feed is a complete list on every run (full replace).

import type { FeedProvider, FeedRequest, FeedResult } from '../../../../contracts/outbound/dockwatch/provider.js';
import type { IndicatorInput } from '../../../../contracts/outbound/dockwatch.js';
import { readBytes, type FetchFn } from '../http.js';

export interface CertPlOptions {
  readonly baseUrl: string;
  readonly fetchFn: FetchFn;
  readonly maxBytes?: number;
}

const DEFAULT_MAX = 64 * 1024 * 1024;
const HOST_RE = /^[a-z0-9_.-]+$/;

export function normalizeDomain(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const h = raw.trim().toLowerCase().replace(/\.+$/, '');
  if (h === '' || h.includes('/') || h.includes(':') || h.includes(' ')) return null;
  let ascii: string;
  try { ascii = new URL(`http://${h}/`).hostname; } catch { return null; }
  return HOST_RE.test(ascii) && ascii.includes('.') ? ascii : null;
}

export function createCertPlProvider(o: CertPlOptions): FeedProvider {
  const url = `${o.baseUrl}/domains/v2/domains.json`;
  return {
    source: 'certpl:domains',
    async fetchFeed(req: FeedRequest): Promise<FeedResult> {
      const bytes = await readBytes(await o.fetchFn(url, { signal: req.signal }), o.maxBytes ?? DEFAULT_MAX, 'certpl domains');
      const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
      if (!Array.isArray(parsed)) throw new Error('certpl domains: expected a JSON array');
      const seen = new Set<string>();
      const indicators: IndicatorInput[] = [];
      for (const e of parsed as { DomainAddress?: unknown; DeleteDate?: unknown }[]) {
        if (e === null || typeof e !== 'object' || (e.DeleteDate !== null && e.DeleteDate !== undefined)) continue;
        const d = normalizeDomain(e.DomainAddress);
        if (d === null || seen.has(d)) continue;
        seen.add(d);
        indicators.push({ kind: 'host', value: d, severity: 'high' });
      }
      return { indicators, assertions: [], retractedAdvisories: [], nextCursor: null, full: true, urlTemplate: url };
    },
  };
}
