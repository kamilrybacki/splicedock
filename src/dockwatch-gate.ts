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

/** One evaluation scope: the token and the facts derive from the same sources and the same snapshot rows. */
export interface EvidenceCapture {
  readonly evidence: string | null;
  readonly extraFacts: NonNullable<AdmissionDeps['extraFacts']>;
}

export interface GatedHooks {
  /** Resolves mode, required sources and snapshot revisions exactly once; admission evaluates and binds with the result. */
  readonly capture: () => Promise<EvidenceCapture>;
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
  type Facts = Parameters<GatedHooks['extraFacts']>[0];
  const liveOver = async (repo: GateRepo, s: readonly string[], facts: Facts) => ({
    indicatorMatches: await indicatorMatchFacts(repo, s, subjectFromFacts(facts)),
    indicatorSnapshot: await indicatorSnapshotFacts(repo, s, d.maxAgeMs, now()),
  });
  const live = async (facts: Facts) => liveOver(d.repo, await sources(), facts);
  // Reads every required snapshot row once; later reads see that row even if a newer one is published.
  const pin = async (s: readonly string[]): Promise<GateRepo> => {
    const rows = new Map<string, Awaited<ReturnType<GateRepo['currentSnapshot']>>>();
    let failure: unknown;
    let failed = false;
    for (const src of s) {
      try { rows.set(src, await d.repo.currentSnapshot(src)); } catch (e) { failure = e; failed = true; break; }
    }
    return {
      currentSnapshot: async (src) => { if (failed) throw failure; return rows.get(src) ?? null; },
      findIndicators: (src, rev, kind, values) => d.repo.findIndicators(src, rev, kind, values),
    };
  };
  const audited = async (real: Awaited<ReturnType<typeof live>>) => {
    if (!real.indicatorSnapshot.current) d.onAudit?.({ kind: 'snapshot-stale', detail: 'indicator snapshot not current' });
    for (const x of real.indicatorMatches.matches) d.onAudit?.({ kind: 'match', detail: JSON.stringify(x) });
    return CLEAN;
  };
  return {
    capture: async () => {
      const m = await mode();
      if (m === 'off') return { evidence: DISABLED_EVIDENCE, extraFacts: async () => CLEAN };
      const s = await sources();
      const pinned = await pin(s);
      const evidence = m === 'audit' ? AUDIT_EVIDENCE : await indicatorEvidenceToken(pinned, s);
      return {
        evidence,
        extraFacts: async (facts) => {
          const real = await liveOver(pinned, s, facts);
          return m === 'enforce' ? real : audited(real);
        },
      };
    },
    evidence: async () => {
      const m = await mode();
      return m === 'off' ? DISABLED_EVIDENCE : m === 'audit' ? AUDIT_EVIDENCE : indicatorEvidenceToken(d.repo, await sources());
    },
    extraFacts: async (facts) => {
      const m = await mode();
      if (m === 'off') return CLEAN;
      const real = await live(facts);
      return m === 'enforce' ? real : audited(real);
    },
    evidenceFresh: async () => {
      const m = await mode();
      return m === 'enforce' ? (await indicatorSnapshotFacts(d.repo, await sources(), d.maxAgeMs, now())).current : true;
    },
  };
}
