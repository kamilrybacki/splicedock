// Matches a subject's identity (endpoint host, package) against the current Dockwatch
// snapshots. Supplies the `indicatorMatches` fact for the indicator-match check.
// Any missing snapshot or store error makes the result incomplete (fail closed).

import type { DockwatchRepository, IndicatorInput } from '../../contracts/outbound/dockwatch.js';

export interface PackageRef { readonly ecosystem: string; readonly name: string; readonly version?: string }
export interface MatchSubject { readonly hosts: readonly string[]; readonly packages: readonly PackageRef[] }
export type IndicatorMatch = { readonly source: string; readonly kind: string; readonly value: string; readonly severity: string };
export type IndicatorMatchFacts = { readonly complete: boolean; readonly matches: readonly IndicatorMatch[] };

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

export async function indicatorMatchFacts(repo: Repo, sources: readonly string[], subject: MatchSubject): Promise<IndicatorMatchFacts> {
  if (sources.length === 0) return { complete: false, matches: [] };
  const hosts = [...new Set(subject.hosts.flatMap(hostCandidates))];
  const packages = [...new Set(subject.packages.flatMap(packageCandidates))];
  try {
    const matches: IndicatorMatch[] = [];
    for (const source of sources) {
      const snap = await repo.currentSnapshot(source);
      if (snap === null) return { complete: false, matches: [] };
      const found: IndicatorInput[] = [
        ...(hosts.length ? await repo.findIndicators(source, snap.revision, 'host', hosts) : []),
        ...(packages.length ? await repo.findIndicators(source, snap.revision, 'package', packages) : []),
      ];
      for (const f of found) matches.push({ source, kind: f.kind, value: f.value, severity: f.severity });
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
