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
