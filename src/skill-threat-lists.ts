// Composition: compares the skills with the threat sources that name packages, repositories and hosts (ADR 0020).
//
// Only the featured sources take part. Other custom sources may hold package indicators too, but they
// never had an effect on skills, and an update must not start to hold skills back because of them.

import { createHash } from 'node:crypto';
import { logger } from './common/logger.js';
import type { DockwatchRepository } from './contracts/outbound/dockwatch.js';
import type { SourceMode } from './contracts/outbound/dockwatch-sources.js';
import { FEATURED_SOURCES } from './services/dockwatch-sources/featured.js';
import { sourceId } from './services/dockwatch-sources/definition.js';
import { enforcementOf } from './services/mcp-guard/indicator-match.js';
import { mentionsIn, threatList, type Mention, type MentionCheck, type ThreatList } from './services/skills/base.js';

export interface SkillThreatListDeps {
  readonly repo: Pick<DockwatchRepository, 'currentSnapshot' | 'listIndicators'>;
  /** The active custom sources and their modes. */
  readonly active: () => Promise<ReadonlyMap<string, SourceMode>>;
  /** False: nothing is compared (the "Dockwatch enforcement" switch). */
  readonly enabled: () => Promise<boolean>;
  /** False: what a skill mentions is only logged (the "Dockwatch blocking" switch). */
  readonly blocking: () => Promise<boolean>;
  /** `custom:<id>` of the sources to compare with; the featured ones by default. */
  readonly sources?: readonly string[];
  /** Once for what a skill mentions, and again when that or its effect changes. `mentions` names the first ones. */
  readonly onMention?: (info: {
    readonly skill: string; readonly source: string; readonly mode: SourceMode; readonly held: boolean;
    readonly count: number; readonly mentions: readonly string[];
  }) => void;
}

export interface SkillThreatLists {
  /** For the skill registry: one snapshot of the lists that are in use. */
  current(): Promise<MentionCheck | undefined>;
  /** Whether a scan now would compare with something else than the last one did. */
  outdated(): Promise<boolean>;
}

interface List {
  readonly source: string;
  readonly mode: SourceMode;
  readonly entries: ThreatList;
  readonly fingerprint: string;
}

interface Loaded {
  readonly revision: number;
  readonly entries: ThreatList;
  readonly fingerprint: string;
}

const MAX_LOGGED = 10;
const MAX_REMEMBERED = 10_000;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export function createSkillThreatLists(d: SkillThreatListDeps): SkillThreatLists {
  const sources = d.sources ?? FEATURED_SOURCES.map(({ definition }) => sourceId(definition));
  const loaded = new Map<string, Loaded>();
  /** What the last scan compared with. */
  let used = '';
  /** Results by list and content, because every refresh reads the same files again. */
  const results = new Map<string, readonly Mention[]>();
  const reported = new Set<string>();

  const load = async (source: string): Promise<Loaded | undefined> => {
    const snapshot = await d.repo.currentSnapshot(source);
    if (snapshot === null) return undefined;
    const known = loaded.get(source);
    if (known?.revision === snapshot.revision) return known;
    const indicators = await d.repo.listIndicators(source, snapshot.revision);
    // A list is published every hour, and it is mostly the same one.
    const lines = indicators.map(({ kind, value, severity }) => `${kind} ${value} ${severity}`).sort();
    const fingerprint = sha256(lines.join('\n'));
    const next = { revision: snapshot.revision, fingerprint, entries: known?.fingerprint === fingerprint ? known.entries : threatList(indicators) };
    loaded.set(source, next);
    return next;
  };

  const read = async (): Promise<{ readonly lists: readonly List[]; readonly blocking: boolean; readonly state: string }> => {
    const active = await d.active();
    const wanted = sources.filter((source) => active.has(source));
    if (wanted.length === 0 || !(await d.enabled())) return { lists: [], blocking: false, state: '' };
    const lists: List[] = [];
    for (const source of wanted) {
      const list = await load(source);
      if (list !== undefined) lists.push({ source, mode: active.get(source)!, ...list });
    }
    const blocking = await d.blocking();
    return { lists, blocking, state: JSON.stringify([blocking, ...lists.map(({ source, mode, fingerprint }) => [source, mode, fingerprint])]) };
  };

  const mentionsOf = (list: List, digest: string, files: Parameters<MentionCheck>[2]): readonly Mention[] => {
    const key = `${list.fingerprint} ${digest}`;
    const known = results.get(key);
    if (known !== undefined) return known;
    if (results.size >= MAX_REMEMBERED) results.clear();
    // The worst first, because the log, a review and the card show only the first ones.
    const mentions = mentionsIn(files, list.entries).sort((a, b) => Number(b.label === 'malicious') - Number(a.label === 'malicious'));
    results.set(key, mentions);
    return mentions;
  };

  const report = (skill: string, { source, mode }: List, mentions: readonly Mention[], held: boolean): void => {
    if (mentions.length === 0) return;
    const key = sha256(JSON.stringify([skill, source, mode, held, mentions.map(({ value, label }) => [value, label])]));
    if (reported.has(key)) return;
    if (reported.size >= MAX_REMEMBERED) reported.clear();
    reported.add(key);
    d.onMention?.({ skill, source, mode, held, count: mentions.length, mentions: mentions.slice(0, MAX_LOGGED).map(({ value }) => value) });
  };

  return {
    async current() {
      used = 'unread'; // stays when the database cannot be read, so that the next look tries again
      const { lists, blocking, state } = await read();
      used = state;
      if (lists.length === 0) return undefined;
      return (skill, digest, files) => {
        let action: 'block' | 'review' | 'none' = 'none';
        // Every mention decides, also those that nothing shows.
        const findings = lists.flatMap((list) => {
          const mentions = mentionsOf(list, digest, files);
          const effects = blocking ? mentions.map(({ label }) => enforcementOf(list.mode, label)) : [];
          if (effects.includes('critical')) action = 'block';
          else if (effects.includes('review') && action === 'none') action = 'review';
          report(skill, list, mentions, effects.some((effect) => effect !== 'none'));
          return mentions.map(({ value, label, file, line }) => ({
            ruleId: `listed:${list.source.replace(/^custom:/, '')}`,
            severity: label === 'malicious' ? 'high' as const : 'medium' as const,
            file, line, excerpt: value,
          }));
        });
        return { action, findings: findings.sort((a, b) => Number(b.severity === 'high') - Number(a.severity === 'high')) };
      };
    },
    async outdated() {
      try {
        return (await read()).state !== used;
      } catch {
        return false; // the database cannot be read: the lists of the last scan stay in use
      }
    },
  };
}

/**
 * Scans the skills again when a list, its mode or a switch changed since the last scan, also when that
 * happened on another replica. `look` does it now, for a change made here.
 */
export function watchSkillThreatLists(
  lists: Pick<SkillThreatLists, 'outdated'>,
  rescan: () => Promise<unknown>,
  everyMs = 60_000,
): { readonly look: () => void; readonly stop: () => void } {
  let running = false;
  let again = false;
  const look = async (): Promise<void> => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        if (await lists.outdated()) await rescan();
      } while (again);
    } catch (error) {
      logger.warn('skill rescan after a change of a threat list failed', { error: error instanceof Error ? error.message : String(error) });
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void look(), everyMs).unref();
  return { look: () => void look(), stop: () => clearInterval(timer) };
}
