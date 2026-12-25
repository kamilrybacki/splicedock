// Composition-root gate: when the runtime "Dockwatch enforcement" switch is off, the indicator
// hooks report a clean, current state (fail-open) under a constant evidence token, so flipping the
// switch changes the token and every bound admission is re-assessed.
//
// Custom (optional) sources are matched with a per-source mode and never fail closed: a missing or
// errored one is skipped, and only the ones that HAVE a snapshot enter the evidence token. Their
// mode is part of it, so a changed mode also re-assesses every bound admission.

import type { DockwatchRepository } from './contracts/outbound/dockwatch.js';
import { indicatorEvidenceToken, indicatorSnapshotFacts, staleSnapshotSources } from './services/mcp-guard/snapshot-facts.js';
import type { AdmissionDeps } from './services/mcp-guard/admission.js';
import {
  enforcementOf, indicatorMatchFacts, subjectFromFacts, type IndicatorMatch, type IndicatorMode,
} from './services/mcp-guard/indicator-match.js';

export const DISABLED_EVIDENCE = 'dockwatch:disabled';
export const AUDIT_EVIDENCE = 'dockwatch:audit';
/** Only custom sources are in use and none has data yet, so there is nothing to compare with. */
export const UNLOADED_EVIDENCE = 'dockwatch:not-loaded';

type GateRepo = Pick<DockwatchRepository, 'currentSnapshot' | 'findIndicators'>;
type SnapshotRow = Awaited<ReturnType<GateRepo['currentSnapshot']>>;

export interface GateDeps {
  readonly repo: GateRepo;
  /** Required indicator sources; a function lets runtime switches drop individual feeds. */
  readonly sources: readonly string[] | (() => Promise<readonly string[]>);
  /** Optional custom sources: matched when they have a snapshot, skipped otherwise. */
  readonly optionalSources?: () => Promise<readonly string[]>;
  /** Per-source enforcement mode for custom sources; undefined means `audit` (a safe default). */
  readonly modeOf?: (source: string) => IndicatorMode | undefined;
  /** Called (ids and labels only, never the matched value) for every match that has no effect. */
  readonly onSourceAudit?: (info: { readonly source: string; readonly kind: string; readonly label: string; readonly mode: string }) => void;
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
  /** Required sources whose snapshot is missing or aged (enforce mode only); for deny diagnostics. */
  readonly staleSources: () => Promise<readonly string[]>;
}

const CLEAN = { indicatorMatches: { complete: true, matches: [] }, indicatorSnapshot: { current: true } } as const;

export function gateIndicatorHooks(d: GateDeps): GatedHooks {
  const now = d.now ?? Date.now;
  const on = (): Promise<boolean> => d.enabled().catch(() => true); // unknown state keeps enforcing
  const blocking = (): Promise<boolean> => (d.blocking ? d.blocking().catch(() => true) : Promise.resolve(true));
  const sources = async (): Promise<readonly string[]> => (typeof d.sources === 'function' ? d.sources() : d.sources);
  const optionalSources = async (): Promise<readonly string[]> => (d.optionalSources ? d.optionalSources() : []);
  // Off wins over audit; audit wins over enforce.
  const mode = async (): Promise<'off' | 'audit' | 'enforce'> => (!(await on()) ? 'off' : !(await blocking()) ? 'audit' : 'enforce');
  type Facts = Parameters<GatedHooks['extraFacts']>[0];
  const liveOver = async (repo: GateRepo, required: readonly string[], optional: readonly string[], facts: Facts) => ({
    indicatorMatches: await indicatorMatchFacts(repo, required, subjectFromFacts(facts), {
      optionalSources: optional,
      modeOf: (src) => d.modeOf?.(src) ?? 'audit',
    }),
    indicatorSnapshot: await indicatorSnapshotFacts(repo, required, d.maxAgeMs, now()),
  });
  // Reads every required snapshot strictly and every optional one leniently, once, into one scope.
  const scope = async (required: readonly string[], optional: readonly string[]): Promise<{ readonly repo: GateRepo; readonly evidence: string | null }> => {
    const req = [...new Set(required)];
    const opt = [...new Set(optional)].filter(s => !req.includes(s));
    const rows = new Map<string, SnapshotRow>();
    let failure: unknown;
    let failed = false;
    for (const src of req) {
      try { rows.set(src, await d.repo.currentSnapshot(src)); }
      catch (e) { failure = e; failed = true; break; }
    }
    if (!failed) {
      for (const src of opt) {
        try { rows.set(src, await d.repo.currentSnapshot(src)); }
        catch { /* optional: treated as no snapshot */ }
      }
    }
    const repo: GateRepo = {
      currentSnapshot: async (src) => { if (failed) throw failure; return rows.get(src) ?? null; },
      findIndicators: (src, rev, kind, values) => d.repo.findIndicators(src, rev, kind, values),
    };
    const optParts = [...opt].sort().flatMap((src) => {
      const row = rows.get(src);
      return row ? [`${src}@${row.revision}:${d.modeOf?.(src) ?? 'audit'}`] : [];
    });
    // With no required sources there is no base token: the optional parts stand alone.
    // With required sources nothing changes: a missing required snapshot keeps the token null.
    let evidence: string | null;
    if (req.length === 0) {
      evidence = optParts.length ? optParts.join(',') : opt.length ? UNLOADED_EVIDENCE : null;
    } else {
      const base = await indicatorEvidenceToken(repo, req);
      evidence = base === null ? null : optParts.length ? `${base};${optParts.join(',')}` : base;
    }
    return { repo, evidence };
  };
  const report = (matches: readonly IndicatorMatch[]): void => {
    if (!d.onSourceAudit) return;
    for (const m of matches) {
      if (m.mode === undefined || enforcementOf(m.mode, m.severity) !== 'none') continue;
      try { d.onSourceAudit({ source: m.source, kind: m.kind, label: m.severity, mode: m.mode }); }
      catch { /* logging must never change the verdict */ }
    }
  };
  const audited = async (real: Awaited<ReturnType<typeof liveOver>>) => {
    if (!real.indicatorSnapshot.current) d.onAudit?.({ kind: 'snapshot-stale', detail: 'indicator snapshot not current' });
    for (const x of real.indicatorMatches.matches) d.onAudit?.({ kind: 'match', detail: JSON.stringify(x) });
    return CLEAN;
  };
  return {
    capture: async () => {
      const m = await mode();
      if (m === 'off') return { evidence: DISABLED_EVIDENCE, extraFacts: async () => CLEAN };
      const required = await sources();
      const optional = await optionalSources();
      const sc = await scope(required, optional);
      const evidence = m === 'audit' ? AUDIT_EVIDENCE : sc.evidence;
      return {
        evidence,
        extraFacts: async (facts) => {
          const real = await liveOver(sc.repo, required, optional, facts);
          report(real.indicatorMatches.matches);
          return m === 'enforce' ? real : audited(real);
        },
      };
    },
    evidence: async () => {
      const m = await mode();
      if (m === 'off') return DISABLED_EVIDENCE;
      if (m === 'audit') return AUDIT_EVIDENCE;
      return (await scope(await sources(), await optionalSources())).evidence;
    },
    extraFacts: async (facts) => {
      const m = await mode();
      if (m === 'off') return CLEAN;
      const required = await sources();
      const optional = await optionalSources();
      const sc = await scope(required, optional);
      const real = await liveOver(sc.repo, required, optional, facts);
      report(real.indicatorMatches.matches);
      return m === 'enforce' ? real : audited(real);
    },
    evidenceFresh: async () => {
      const m = await mode();
      if (m !== 'enforce') return true;
      const required = await sources();
      // Nothing required can be stale; with required sources a missing/stale one is not fresh.
      if (required.length === 0) return true;
      return (await indicatorSnapshotFacts(d.repo, required, d.maxAgeMs, now())).current;
    },
    staleSources: async () => {
      if ((await mode()) !== 'enforce') return [];
      return staleSnapshotSources(d.repo, await sources(), d.maxAgeMs, now());
    },
  };
}
