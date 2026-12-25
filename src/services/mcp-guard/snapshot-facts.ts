// Supplies the `indicatorSnapshot` fact for the indicator-snapshot check: true only
// when every required Dockwatch source has a snapshot no older than maxAgeMs.
// Any missing source or repository error is "not current" (fail closed).

import type { DockwatchRepository } from '../../contracts/outbound/dockwatch.js';

export async function indicatorSnapshotFacts(
  repo: Pick<DockwatchRepository, 'currentSnapshot'>,
  sources: readonly string[],
  maxAgeMs: number,
  now: number,
): Promise<{ readonly current: boolean }> {
  if (sources.length === 0) return { current: false };
  try {
    for (const source of sources) {
      const row = await repo.currentSnapshot(source);
      if (row === null || now - row.publishedAt > maxAgeMs) return { current: false };
    }
    return { current: true };
  } catch {
    return { current: false };
  }
}

/**
 * Opaque token naming the exact snapshot revision of every required source, or null when any is
 * missing (or the store fails). Admissions record it so a newer revision forces re-assessment.
 */
export async function indicatorEvidenceToken(
  repo: Pick<DockwatchRepository, 'currentSnapshot'>,
  sources: readonly string[],
): Promise<string | null> {
  if (sources.length === 0) return null;
  try {
    const parts: string[] = [];
    for (const source of [...sources].sort()) {
      const row = await repo.currentSnapshot(source);
      if (row === null) return null;
      parts.push(`${source}@${row.revision}`);
    }
    return parts.join(',');
  } catch {
    return null;
  }
}

/**
 * Required sources whose snapshot is missing or older than `maxAgeMs`, for a deny log.
 * Source names are configuration, never feed content. A store failure lists every source.
 */
export async function staleSnapshotSources(
  repo: Pick<DockwatchRepository, 'currentSnapshot'>,
  sources: readonly string[],
  maxAgeMs: number,
  now: number,
): Promise<readonly string[]> {
  const stale: string[] = [];
  try {
    for (const source of sources) {
      const row = await repo.currentSnapshot(source);
      if (row === null || now - row.publishedAt > maxAgeMs) stale.push(source);
    }
    return stale;
  } catch {
    return [...sources];
  }
}

/**
 * Sources whose revision differs between two {@link indicatorEvidenceToken} values (a source present in
 * only one of them counts as changed). A null admitted token (an admission bound to no revision) changes
 * every current source.
 */
export function changedEvidenceSources(admitted: string | null, current: string | null): readonly string[] {
  const parse = (token: string | null): Map<string, string> => {
    const out = new Map<string, string>();
    if (token === null || token.length === 0) return out;
    for (const part of token.split(/[,;]/)) {
      const at = part.lastIndexOf('@');
      if (at > 0) out.set(part.slice(0, at), part.slice(at + 1));
    }
    return out;
  };
  const before = parse(admitted);
  const after = parse(current);
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names].filter((name) => before.get(name) !== after.get(name)).sort();
}
