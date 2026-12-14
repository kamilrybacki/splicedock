// Composition-root gate: when the runtime "Dockwatch enforcement" switch is off, the indicator
// hooks report a clean, current state (fail-open) under a constant evidence token, so flipping the
// switch changes the token and every bound admission is re-assessed.

import type { DockwatchRepository } from './contracts/outbound/dockwatch.js';
import { indicatorEvidenceToken, indicatorSnapshotFacts } from './services/mcp-guard/snapshot-facts.js';
import type { AdmissionDeps } from './services/mcp-guard/admission.js';
import { indicatorMatchFacts, subjectFromFacts } from './services/mcp-guard/indicator-match.js';

export const DISABLED_EVIDENCE = 'dockwatch:disabled';
export const AUDIT_EVIDENCE = 'dockwatch:audit';

type GateRepo = Pick<DockwatchRepository, 'currentSnapshot' | 'findIndicators'>;

export interface GateDeps {
  readonly repo: GateRepo;
  /** Required indicator sources; a function lets runtime switches drop individual feeds. */
  readonly sources: readonly string[] | (() => Promise<readonly string[]>);
  readonly maxAgeMs: number;
  readonly enabled: () => Promise<boolean>;
  /** false = audit-only: facts are computed and reported to `onAudit`, but the guard sees a clean state. */
  readonly blocking?: () => Promise<boolean>;
  readonly onAudit?: (finding: { readonly kind: 'match' | 'snapshot-stale'; readonly detail: string }) => void;
  readonly now?: () => number;
}

export interface GatedHooks {
  readonly evidence: () => Promise<string | null>;
  readonly extraFacts: NonNullable<AdmissionDeps['extraFacts']>;
  readonly evidenceFresh: () => Promise<boolean>;
}

const CLEAN = { indicatorMatches: { complete: true, matches: [] }, indicatorSnapshot: { current: true } } as const;

export function gateIndicatorHooks(d: GateDeps): GatedHooks {
  const now = d.now ?? Date.now;
  const on = (): Promise<boolean> => d.enabled().catch(() => true); // unknown state keeps enforcing
  const blocking = (): Promise<boolean> => (d.blocking ? d.blocking().catch(() => true) : Promise.resolve(true));
  const sources = async (): Promise<readonly string[]> => (typeof d.sources === 'function' ? d.sources() : d.sources);
  // Off wins over audit; audit wins over enforce.
  const mode = async (): Promise<'off' | 'audit' | 'enforce'> => (!(await on()) ? 'off' : !(await blocking()) ? 'audit' : 'enforce');
  const live = async (facts: Parameters<GatedHooks['extraFacts']>[0]) => {
    const s = await sources();
    return {
      indicatorMatches: await indicatorMatchFacts(d.repo, s, subjectFromFacts(facts)),
      indicatorSnapshot: await indicatorSnapshotFacts(d.repo, s, d.maxAgeMs, now()),
    };
  };
  return {
    evidence: async () => {
      const m = await mode();
      return m === 'off' ? DISABLED_EVIDENCE : m === 'audit' ? AUDIT_EVIDENCE : indicatorEvidenceToken(d.repo, await sources());
    },
    extraFacts: async (facts) => {
      const m = await mode();
      if (m === 'off') return CLEAN;
      const real = await live(facts);
      if (m === 'enforce') return real;
      if (!real.indicatorSnapshot.current) d.onAudit?.({ kind: 'snapshot-stale', detail: 'indicator snapshot not current' });
      for (const x of real.indicatorMatches.matches) d.onAudit?.({ kind: 'match', detail: JSON.stringify(x) });
      return CLEAN;
    },
    evidenceFresh: async () => {
      const m = await mode();
      return m === 'enforce' ? (await indicatorSnapshotFacts(d.repo, await sources(), d.maxAgeMs, now())).current : true;
    },
  };
}
