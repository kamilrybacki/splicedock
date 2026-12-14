// threat.cafe signed supply-chain feed (CC-BY-4.0, https://threat.cafe).
// <base>/feed.json is OSV-like; <base>/feed.json.sig is
// {algorithm:"Ed25519", key_id, sha256, signature_b64}. The Ed25519 signature is over the
// RAW feed bytes, so it is verified BEFORE the bytes are parsed. The public key is pinned
// by the operator (never fetched from the feed's own origin), the key id must match, and
// an expired feed is rejected so the scheduler keeps the previous snapshot.
// Only verdict "known_bad" produces indicators; "vulnerable" / "no_known_bad" never do.
// Versioned records yield per-version keys only, so a bad axios@1.14.1 never blocks axios.

import { createHash, createPublicKey, verify } from 'node:crypto';
import type { FeedProvider, FeedRequest, FeedResult } from '../../../../contracts/outbound/dockwatch/provider.js';
import type { AssertionInput, IndicatorInput } from '../../../../contracts/outbound/dockwatch.js';
import { readBytes, type FetchFn } from '../http.js';

export interface ThreatCafeOptions {
  readonly baseUrl: string;
  readonly fetchFn: FetchFn;
  /** Pinned Ed25519 public key, SPKI PEM. */
  readonly publicKeyPem: string;
  /** Pinned key id; a signature naming another key is refused. */
  readonly keyId: string;
  readonly now?: () => number;
  readonly maxBytes?: number;
}

const DEFAULT_MAX = 32 * 1024 * 1024;

interface SigFile { algorithm?: unknown; key_id?: unknown; sha256?: unknown; signature_b64?: unknown }
interface Vuln {
  id?: unknown; withdrawn?: unknown;
  affected?: { package?: { ecosystem?: unknown; name?: unknown }; versions?: unknown }[];
  database_specific?: { verdict?: unknown };
}

function verifySignature(o: ThreatCafeOptions, feed: Uint8Array, sigRaw: Uint8Array): void {
  const sig = JSON.parse(new TextDecoder().decode(sigRaw)) as SigFile;
  if (sig.algorithm !== 'Ed25519') throw new Error('threat.cafe: unsupported signature algorithm');
  if (sig.key_id !== o.keyId) throw new Error('threat.cafe: signature key id does not match the pinned key');
  if (typeof sig.signature_b64 !== 'string') throw new Error('threat.cafe: signature missing');
  if (typeof sig.sha256 === 'string' && sig.sha256 !== createHash('sha256').update(feed).digest('hex')) {
    throw new Error('threat.cafe: feed digest mismatch');
  }
  const ok = verify(null, feed, createPublicKey(o.publicKeyPem), Buffer.from(sig.signature_b64, 'base64'));
  if (!ok) throw new Error('threat.cafe: signature verification failed');
}

export function createThreatCafeProvider(o: ThreatCafeOptions): FeedProvider {
  const feedUrl = `${o.baseUrl}/feed.json`;
  const now = o.now ?? Date.now;
  return {
    source: 'threatcafe',
    async fetchFeed(req: FeedRequest): Promise<FeedResult> {
      const cap = o.maxBytes ?? DEFAULT_MAX;
      const get = (u: string) => o.fetchFn(u, { signal: req.signal });
      const feed = await readBytes(await get(feedUrl), cap, 'threat.cafe feed');
      const sigBytes = await readBytes(await get(`${feedUrl}.sig`), 64 * 1024, 'threat.cafe signature');
      verifySignature(o, feed, sigBytes);
      const doc = JSON.parse(new TextDecoder().decode(feed)) as { expires?: unknown; vulnerabilities?: unknown };
      const expires = typeof doc.expires === 'string' ? Date.parse(doc.expires) : NaN;
      if (!Number.isFinite(expires) || expires <= now()) throw new Error('threat.cafe: feed expired or has no expiry');
      if (!Array.isArray(doc.vulnerabilities)) throw new Error('threat.cafe: vulnerabilities missing');
      const indicators: IndicatorInput[] = [];
      const assertions: AssertionInput[] = [];
      const retracted: string[] = [];
      for (const v of doc.vulnerabilities as Vuln[]) {
        if (typeof v.id !== 'string') continue;
        if (typeof v.withdrawn === 'string') { retracted.push(v.id); continue; }
        if (v.database_specific?.verdict !== 'known_bad') continue;
        for (const a of v.affected ?? []) {
          const { ecosystem, name } = a.package ?? {};
          if (typeof ecosystem !== 'string' || typeof name !== 'string') continue;
          const pkg = `${ecosystem.toLowerCase()}:${name}`;
          assertions.push({ advisoryId: v.id, packageKey: pkg, withdrawn: false });
          const versions = Array.isArray(a.versions) ? a.versions.filter((x): x is string => typeof x === 'string') : [];
          if (versions.length === 0) indicators.push({ kind: 'package', value: pkg, severity: 'critical' });
          for (const ver of versions) indicators.push({ kind: 'package', value: `${pkg}@${ver}`, severity: 'critical' });
        }
      }
      return { indicators, assertions, retractedAdvisories: retracted, nextCursor: null, full: true, urlTemplate: feedUrl };
    },
  };
}
