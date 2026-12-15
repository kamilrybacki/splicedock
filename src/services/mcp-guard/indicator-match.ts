// Matches a subject's identity (endpoint host, package) against the current Dockwatch
// snapshots. Supplies the `indicatorMatches` fact for the indicator-match check.
// Any missing snapshot or store error makes the result incomplete (fail closed).

import type { DockwatchRepository, IndicatorInput } from '../../contracts/outbound/dockwatch.js';

export interface PackageRef { readonly ecosystem: string; readonly name: string; readonly version?: string }
export interface MatchSubject { readonly hosts: readonly string[]; readonly packages: readonly PackageRef[] }
/** Per-source enforcement mode for custom (optional) sources; built-in sources have none. */
export type IndicatorMode = 'audit' | 'review' | 'block';
export type IndicatorMatch = {
  readonly source: string;
  readonly kind: string;
  readonly value: string;
  readonly severity: string;
  readonly mode?: IndicatorMode;
};
export type IndicatorMatchFacts = { readonly complete: boolean; readonly matches: readonly IndicatorMatch[] };

export interface IndicatorMatchOptions {
  /** Custom sources matched when they have a snapshot; missing/errored ones are skipped (never fail closed). */
  readonly optionalSources?: readonly string[];
  /** Enforcement mode for a source; built-in sources return undefined (and carry no mode). */
  readonly modeOf?: (source: string) => IndicatorMode | undefined;
}

/**
 * Effective enforcement of a labelled match under a mode (ADR 0018). `none` means no signal.
 * An unknown mode or label never denies: a bad custom source can at worst log a warning.
 */
export function enforcementOf(mode: string, label: string): 'critical' | 'review' | 'none' {
  if (label !== 'malicious' && label !== 'suspicious' && label !== 'informational') return 'none';
  if (mode === 'block') {
    if (label === 'malicious') return 'critical';
    if (label === 'suspicious') return 'review';
    return 'none';
  }
  if (mode === 'review') return label === 'informational' ? 'none' : 'review';
  return 'none';
}

const HOST_RE = /^[a-z0-9_.-]+$/;

/** The host and each parent domain (never a bare TLD, unless the host is a single label). */
export function hostCandidates(raw: string): string[] {
  let h = raw.trim().toLowerCase();
  if (h.startsWith('[')) return [];
  h = h.replace(/:\d+$/, '').replace(/\.+$/, '');
  if (h === '') return [];
  let ascii: string;
  try { ascii = new URL(`http://${h}/`).hostname; } catch { return []; }
  if (ascii === '' || !HOST_RE.test(ascii)) return [];
  const labels = ascii.split('.');
  if (labels.length === 1) return [ascii];
  const out: string[] = [];
  for (let i = 0; i <= labels.length - 2; i++) out.push(labels.slice(i).join('.'));
  return out;
}

export function packageCandidates(p: PackageRef): string[] {
  const base = `${p.ecosystem.toLowerCase()}:${p.name}`;
  return p.version ? [`${base}@${p.version}`, base] : [base];
}

type Repo = Pick<DockwatchRepository, 'currentSnapshot' | 'findIndicators'>;

const findIn = async (
  repo: Repo, source: string, revision: number, hosts: readonly string[], packages: readonly string[],
): Promise<IndicatorInput[]> => [
  ...(hosts.length ? await repo.findIndicators(source, revision, 'host', hosts) : []),
  ...(packages.length ? await repo.findIndicators(source, revision, 'package', packages) : []),
];

export async function indicatorMatchFacts(
  repo: Repo, sources: readonly string[], subject: MatchSubject, options: IndicatorMatchOptions = {},
): Promise<IndicatorMatchFacts> {
  const optionalSources = options.optionalSources ?? [];
  // No required sources is fail-closed, unless optional sources are configured: then the match
  // only looks at those (a missing optional snapshot is skipped, so it stays complete).
  if (sources.length === 0 && optionalSources.length === 0) return { complete: false, matches: [] };
  const hosts = [...new Set(subject.hosts.flatMap(hostCandidates))];
  const packages = [...new Set(subject.packages.flatMap(packageCandidates))];
  const required = new Set(sources);
  const optional = [...new Set(optionalSources)].filter(s => !required.has(s));
  try {
    const matches: IndicatorMatch[] = [];
    for (const source of sources) {
      const snap = await repo.currentSnapshot(source);
      if (snap === null) return { complete: false, matches: [] };
      for (const f of await findIn(repo, source, snap.revision, hosts, packages)) {
        matches.push({ source, kind: f.kind, value: f.value, severity: f.severity });
      }
    }
    for (const source of optional) {
      const mode = options.modeOf?.(source);
      try {
        const snap = await repo.currentSnapshot(source);
        if (snap === null) continue;
        for (const f of await findIn(repo, source, snap.revision, hosts, packages)) {
          matches.push(mode === undefined
            ? { source, kind: f.kind, value: f.value, severity: f.severity }
            : { source, kind: f.kind, value: f.value, severity: f.severity, mode });
        }
      } catch { /* an optional source never fails the match closed */ }
    }
    return { complete: true, matches };
  } catch {
    return { complete: false, matches: [] };
  }
}

/** Reads the `subject` fact ({hosts, packages}) a driver attaches to its admission facts. */
export function subjectFromFacts(facts: Readonly<Record<string, unknown>>): MatchSubject {
  const raw = facts['subject'];
  const o = (raw !== null && typeof raw === 'object' ? raw : {}) as { hosts?: unknown; packages?: unknown };
  const hosts = Array.isArray(o.hosts) ? o.hosts.filter((h): h is string => typeof h === 'string') : [];
  const packages = Array.isArray(o.packages)
    ? o.packages.filter((p): p is PackageRef => p !== null && typeof p === 'object'
      && typeof (p as PackageRef).ecosystem === 'string' && typeof (p as PackageRef).name === 'string')
    : [];
  return { hosts, packages };
}
