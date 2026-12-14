// Composition-root gate: when the runtime "Dockwatch enforcement" switch is off, the indicator
// hooks report a clean, current state (fail-open) under a constant evidence token, so flipping the
// switch changes the token and every bound admission is re-assessed.

import type { DockwatchRepository } from './contracts/outbound/dockwatch.js';
import { indicatorEvidenceToken, indicatorSnapshotFacts } from './services/mcp-guard/snapshot-facts.js';
import type { AdmissionDeps } from './services/mcp-guard/admission.js';
import { indicatorMatchFacts, subjectFromFacts } from './services/mcp-guard/indicator-match.js';

export const DISABLED_EVIDENCE = 'dockwatch:disabled';

type GateRepo = Pick<DockwatchRepository, 'currentSnapshot' | 'findIndicators'>;

export interface GateDeps {
  readonly repo: GateRepo;
  readonly sources: readonly string[];
  readonly maxAgeMs: number;
  readonly enabled: () => Promise<boolean>;
  readonly now?: () => number;
}

export interface GatedHooks {
  readonly evidence: () => Promise<string | null>;
  readonly extraFacts: NonNullable<AdmissionDeps['extraFacts']>;
  readonly evidenceFresh: () => Promise<boolean>;
}

export function gateIndicatorHooks(d: GateDeps): GatedHooks {
  const now = d.now ?? Date.now;
  const on = (): Promise<boolean> => d.enabled().catch(() => true); // unknown state keeps enforcing
  return {
    evidence: async () => ((await on()) ? indicatorEvidenceToken(d.repo, d.sources) : DISABLED_EVIDENCE),
    extraFacts: async (facts) =>
      (await on())
        ? {
            indicatorMatches: await indicatorMatchFacts(d.repo, d.sources, subjectFromFacts(facts)),
            indicatorSnapshot: await indicatorSnapshotFacts(d.repo, d.sources, d.maxAgeMs, now()),
          }
        : { indicatorMatches: { complete: true, matches: [] }, indicatorSnapshot: { current: true } },
    evidenceFresh: async () => ((await on()) ? (await indicatorSnapshotFacts(d.repo, d.sources, d.maxAgeMs, now())).current : true),
  };
}
