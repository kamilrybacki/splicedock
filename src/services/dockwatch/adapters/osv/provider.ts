// OSV malicious-package feed (MAL-* advisories) over plain HTTPS.
// Index: <base>/<ecosystem>/modified_id.csv ("<iso-time>,<id>", newest first);
// record: <base>/<ecosystem>/<id>.json. The cursor is the newest modified time seen.

import { RateLimitedError, type FeedProvider, type FeedRequest, type FeedResult } from '../../../../contracts/outbound/dockwatch/provider.js';
import type { AssertionInput, IndicatorInput } from '../../../../contracts/outbound/dockwatch.js';

export interface OsvOptions {
  readonly baseUrl: string;
  readonly ecosystem: string;
  readonly fetchFn: (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;
  readonly maxIndexBytes?: number;
  readonly maxRecordBytes?: number;
  readonly maxRecords?: number;
}

const DEFAULT_MAX_INDEX = 64 * 1024 * 1024;
const DEFAULT_MAX_RECORD = 1024 * 1024;
const DEFAULT_MAX_RECORDS = 50_000;

interface OsvRecord {
  id?: unknown; withdrawn?: unknown;
  affected?: { package?: { ecosystem?: unknown; name?: unknown }; versions?: unknown }[];
}

async function readText(res: Response, cap: number, what: string): Promise<string> {
  if (res.status === 429 || res.status === 503) {
    const ra = Number(res.headers.get('retry-after'));
    throw new RateLimitedError(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 60_000);
  }
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > cap) throw new Error(`${what}: response exceeds ${cap} bytes`);
  return text;
}

export function createOsvProvider(o: OsvOptions): FeedProvider {
  const eco = o.ecosystem;
  const maxRecords = o.maxRecords ?? DEFAULT_MAX_RECORDS;
  return {
    source: `osv:${eco}`,
    async fetchFeed(req: FeedRequest): Promise<FeedResult> {
      const get = (u: string) => o.fetchFn(u, { signal: req.signal });
      const index = await readText(await get(`${o.baseUrl}/${eco}/modified_id.csv`), o.maxIndexBytes ?? DEFAULT_MAX_INDEX, 'osv index');
      const entries = index.split('\n').flatMap((line) => {
        const [ts, id] = line.trim().split(',');
        return ts && id && id.startsWith('MAL-') && (req.cursor === null || ts > req.cursor) ? [{ ts, id }] : [];
      });
      if (entries.length > maxRecords) throw new Error(`osv index: ${entries.length} records exceeds cap ${maxRecords}`);
      const indicators: IndicatorInput[] = [];
      const assertions: AssertionInput[] = [];
      const retracted: string[] = [];
      for (const { id } of entries) {
        const rec = JSON.parse(await readText(await get(`${o.baseUrl}/${eco}/${id}.json`), o.maxRecordBytes ?? DEFAULT_MAX_RECORD, `osv ${id}`)) as OsvRecord;
        const withdrawn = typeof rec.withdrawn === 'string';
        if (withdrawn) retracted.push(id);
        for (const a of rec.affected ?? []) {
          const name = a.package?.name;
          if (typeof name !== 'string' || a.package?.ecosystem !== eco) continue;
          const pkg = `${eco.toLowerCase()}:${name}`;
          assertions.push({ advisoryId: id, packageKey: pkg, withdrawn });
          if (withdrawn) continue;
          const versions = Array.isArray(a.versions) ? a.versions.filter((v): v is string => typeof v === 'string') : [];
          indicators.push({ kind: 'package', value: pkg, severity: 'critical' });
          for (const v of versions) indicators.push({ kind: 'package', value: `${pkg}@${v}`, severity: 'critical' });
        }
      }
      return {
        indicators, assertions, retractedAdvisories: retracted,
        nextCursor: entries[0]?.ts ?? req.cursor,
        full: req.cursor === null,
        urlTemplate: `${o.baseUrl}/${eco}/modified_id.csv`,
      };
    },
  };
}
