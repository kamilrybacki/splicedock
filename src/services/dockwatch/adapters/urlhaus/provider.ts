// abuse.ch URLhaus recent-URLs feed. Since 2026-10-21 abuse.ch requires a free Auth-Key,
// sent as a header (never in the URL, so urlTemplate carries no credential).
// UNVERIFIED against the live API: written from the documented /v1/urls/recent/ shape
// {query_status, urls:[{url, host, url_status}]}; no key was available to confirm it.
// Only hosts of currently online URLs become indicators. The feed is a rolling window,
// so each run is a complete replacement of the previous one (full).

import { FeedNotConfiguredError, RateLimitedError, type FeedProvider, type FeedRequest, type FeedResult } from '../../../../contracts/outbound/dockwatch/provider.js';
import type { IndicatorInput } from '../../../../contracts/outbound/dockwatch.js';
import { normalizeDomain } from '../certpl/provider.js';
import { isValidSecret } from '../../../../common/secret-limits.js';
import { redactSecrets } from '../../redact.js';
import { readBytes, type FetchFn } from '../http.js';

export interface UrlhausOptions {
  readonly baseUrl: string;
  readonly fetchFn: FetchFn;
  /** abuse.ch Auth-Key, resolved on EVERY fetch (env or the admin UI) so a replacement is live. */
  readonly getAuthKey: () => Promise<string | undefined>;
  readonly maxBytes?: number;
}

const DEFAULT_MAX = 32 * 1024 * 1024;

function hostOf(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const ip = /^\d{1,3}(\.\d{1,3}){3}$/.test(raw) ? raw : null;
  return ip ?? normalizeDomain(raw);
}

export function createUrlhausProvider(o: UrlhausOptions): FeedProvider {
  const url = `${o.baseUrl}/v1/urls/recent/`;
  return {
    source: 'urlhaus:hosts',
    async fetchFeed(req: FeedRequest): Promise<FeedResult> {
      const key = (await o.getAuthKey())?.trim();
      // An unusable key (too short to mask, bad header chars) is treated as not configured: no request is
      // built and the value is never put in a message.
      if (!key || !isValidSecret(key)) throw new FeedNotConfiguredError('no-auth-key');
      // The credential only ever travels over TLS and is never replayed to a redirect target.
      if (!url.startsWith('https://')) throw new Error('urlhaus: base_url must be https to send the Auth-Key');
      let doc: { query_status?: unknown; urls?: unknown };
      try {
        const res = await o.fetchFn(url, { signal: req.signal, headers: { 'Auth-Key': key }, redirect: 'error' });
        const bytes = await readBytes(res, o.maxBytes ?? DEFAULT_MAX, 'urlhaus recent');
        try { doc = JSON.parse(new TextDecoder().decode(bytes)) as typeof doc; } catch { throw new Error('urlhaus: response is not valid JSON'); }
        // Fixed message: never echo a value taken from the response.
        if (doc.query_status !== 'ok' || !Array.isArray(doc.urls)) throw new Error('urlhaus: unexpected response (query_status not ok)');
      } catch (e) {
        if (e instanceof RateLimitedError) throw e;
        // The credential actually used by THIS request is masked, whatever the remembered-key list holds.
        const msg = e instanceof Error ? e.message : String(e);
        const clean = redactSecrets(msg, [key]);
        throw clean === msg && e instanceof Error ? e : new Error(clean);
      }
      const seen = new Set<string>();
      const indicators: IndicatorInput[] = [];
      for (const u of doc.urls as { host?: unknown; url_status?: unknown }[]) {
        if (u?.url_status !== 'online') continue;
        const h = hostOf(u.host);
        if (h === null || seen.has(h)) continue;
        seen.add(h);
        indicators.push({ kind: 'host', value: h, severity: 'high' });
      }
      return { indicators, assertions: [], retractedAdvisories: [], nextCursor: null, full: true, urlTemplate: url };
    },
  };
}
