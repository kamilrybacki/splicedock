// Optional curated starter-pack Dockwatch threat sources.
// Disabled by default; enabled via `mcp_guard.starter_pack: true` (or an explicit ID list)
// or env `SPLICEDOCK_DOCKWATCH_STARTER_PACK=true`. Seeded once via the same idempotent
// mechanism as operator-declared `custom_sources` — no built-in vs custom distinction.

import type { SourceDefinition } from './definition.js';

export const STARTER_PACK_IDS = ['certpl-domains', 'threatcafe'] as const;
export type StarterPackId = (typeof STARTER_PACK_IDS)[number];

export interface SeededSourceEntry {
  readonly definition: SourceDefinition;
  readonly mode: 'audit' | 'review' | 'block';
  readonly active: boolean;
}

const THREATCAFE_PINNED_PEM = [
  '-----BEGIN PUBLIC KEY-----',
  'MCowBQYDK2VwAyEAlKDffC+pQcsaU6HdtN9WWGb4cN6i05RKMLGNz0pUVFc=',
  '-----END PUBLIC KEY-----',
].join('\n');

const THREATCAFE_PROCESSOR = `export function process(v: any) {
  if (!v || typeof v.id !== 'string' || typeof v.withdrawn === 'string') return [];
  if (!v.database_specific || v.database_specific.verdict !== 'known_bad') return [];
  const out: Array<{ kind: 'package'; value: string; label: 'malicious' }> = [];
  const affected = Array.isArray(v.affected) ? v.affected : [];
  for (const a of affected) {
    const pkgObj = a && a.package;
    if (!pkgObj || typeof pkgObj.ecosystem !== 'string' || typeof pkgObj.name !== 'string') continue;
    const pkg = pkgObj.ecosystem.toLowerCase() + ':' + pkgObj.name;
    const versions = Array.isArray(a.versions)
      ? a.versions.filter((x: unknown): x is string => typeof x === 'string')
      : [];
    if (versions.length === 0) {
      out.push({ kind: 'package', value: pkg, label: 'malicious' });
    } else {
      for (const ver of versions) {
        out.push({ kind: 'package', value: pkg + '@' + ver, label: 'malicious' });
      }
    }
  }
  return out;
}`;

const STARTER_CATALOG: Readonly<Record<StarterPackId, SeededSourceEntry>> = {
  'certpl-domains': {
    mode: 'audit',
    active: true,
    definition: {
      apiVersion: 'dockwatch.splicedock/v1',
      id: 'certpl-domains',
      title: 'CERT.pl Phishing Domains',
      category: 'static-dataset',
      fetch: {
        url: 'https://hole.cert.pl/domains/v2/domains.txt',
        secretHeader: 'Authorization',
        intervalMs: 3_600_000,
        maxAgeMs: 86_400_000,
        timeoutMs: 30_000,
        maxBytes: 16 * 1024 * 1024,
      },
      parser: { type: 'text' },
      mapping: { kind: 'host', value: '$', transform: 'lowercase' },
      defaultLabel: 'malicious',
    },
  },
  threatcafe: {
    mode: 'audit',
    active: true,
    definition: {
      apiVersion: 'dockwatch.splicedock/v1',
      id: 'threatcafe',
      title: 'threat.cafe Supply Chain Feed',
      category: 'feed',
      fetch: {
        url: 'https://threat.cafe/feed.json',
        secretHeader: 'Authorization',
        signature: {
          algorithm: 'ed25519',
          url: 'https://threat.cafe/feed.json.sig',
          keyId: 'tc-ed25519-2026-02',
          publicKeyPem: THREATCAFE_PINNED_PEM,
        },
        intervalMs: 3_600_000,
        maxAgeMs: 86_400_000,
        timeoutMs: 30_000,
        maxBytes: 16 * 1024 * 1024,
      },
      parser: { type: 'json', path: '$.vulnerabilities' },
      defaultLabel: 'malicious',
      process: { language: 'ts', source: THREATCAFE_PROCESSOR },
    },
  },
};

const ID_SET: ReadonlySet<string> = new Set(STARTER_PACK_IDS);
const OFF: ReadonlySet<string> = new Set(['false', '0', 'off']);
const ON: ReadonlySet<string> = new Set(['true', '1', 'all', 'on']);

const namesIn = (raw: string): string[] => raw.toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);

function parseEnvSelection(raw: string | undefined): readonly StarterPackId[] | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === '' || OFF.has(trimmed)) return [];
  if (ON.has(trimmed)) return STARTER_PACK_IDS;
  return namesIn(trimmed).filter((s): s is StarterPackId => ID_SET.has(s));
}

/** Names in the variable that are neither a switch nor a source of the pack. They select nothing. */
export function unknownStarterPacks(raw = ''): string[] {
  const names = namesIn(raw);
  if (names.length === 1 && (OFF.has(names[0]!) || ON.has(names[0]!))) return [];
  return names.filter((name) => !ID_SET.has(name));
}

/**
 * Resolves the opt-in starter pack (config or env flag) and merges with explicit operator
 * `custom_sources` (explicit entries win when an id appears in both).
 */
export function mergeStarterPackSources(
  starterPack: boolean | readonly StarterPackId[] | undefined,
  explicit: readonly SeededSourceEntry[],
  envFlag?: string,
): readonly SeededSourceEntry[] {
  const envSelected = parseEnvSelection(envFlag);
  const selectedIds: readonly StarterPackId[] =
    envSelected !== undefined
      ? envSelected
      : starterPack === true
        ? STARTER_PACK_IDS
        : Array.isArray(starterPack)
          ? starterPack
          : [];

  if (selectedIds.length === 0) return explicit;

  const explicitIds = new Set(explicit.map((e) => e.definition.id));
  const merged: SeededSourceEntry[] = [];
  for (const id of selectedIds) {
    if (!explicitIds.has(id)) merged.push(STARTER_CATALOG[id]);
  }
  merged.push(...explicit);
  return merged;
}
