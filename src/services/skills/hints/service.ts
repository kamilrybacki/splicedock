// The request-facing side of discovery hints (ADR 0019): checks the runtime
// toggle, reads the index, and returns the instructions block and tool
// pointers. Every failure resolves to "no hint", which is today's output.

import { logger } from '../../../common/logger.js';
import type { MetricsPort } from '../../../contracts/outbound/metrics.js';
import type { SkillListPage } from '../types.js';

import { buildRankedInstructions, type VisibleSkill } from './instructions.js';
import type { SkillHintIndex } from './index.js';
import { pointerFor } from './pointer.js';
import type { SkillHintsSettings } from './types.js';

/** What the express server uses; implemented by `createSkillHints`. */
export interface SkillHintsPort {
  /** Ranked block for `initialize`, or undefined to keep today's plain list. */
  instructions(globs: readonly string[], profileTools: readonly string[]): Promise<string | undefined>;
  /** Pointer line per tool name, only for the given tools. Empty when off or nothing links. */
  pointers(globs: readonly string[], toolNames: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

export interface SkillHintsDeps {
  readonly index: SkillHintIndex;
  readonly settings: SkillHintsSettings;
  readonly flags: { isEnabled(key: string): Promise<boolean> };
  readonly flagKey: string;
  readonly catalog: { list(globs: readonly string[], cursor?: string): SkillListPage };
  readonly usage?: { stats(): Promise<ReadonlyMap<string, { readonly reads24h: number }>> };
  readonly metrics?: Partial<Pick<MetricsPort, 'skillHints'>>;
  readonly now?: () => number;
}

const USAGE_TTL_MS = 60_000;
const MAX_PAGES = 1_000;

function visibleSkills(catalog: SkillHintsDeps['catalog'], globs: readonly string[]): VisibleSkill[] {
  const out: VisibleSkill[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = catalog.list(globs, cursor);
    for (const skill of result.skills) out.push({ uri: skill.uri, name: skill.frontmatter.name });
    cursor = result.nextCursor;
    if (cursor === undefined) break;
  }
  return out;
}

export function createSkillHints(deps: SkillHintsDeps): SkillHintsPort {
  const now = deps.now ?? Date.now;
  let usageCache: { readonly at: number; readonly reads: ReadonlyMap<string, number> } | undefined;

  const enabled = async (): Promise<boolean> => {
    try { return await deps.flags.isEnabled(deps.flagKey); } catch { return false; }
  };

  const reads = async (): Promise<ReadonlyMap<string, number>> => {
    if (deps.usage === undefined) return new Map();
    if (usageCache !== undefined && now() - usageCache.at < USAGE_TTL_MS) return usageCache.reads;
    try {
      const stats = await deps.usage.stats();
      const fresh = new Map([...stats].map(([path, stat]) => [path, stat.reads24h] as const));
      usageCache = { at: now(), reads: fresh };
      return fresh;
    } catch {
      return new Map(); // usage only orders ties; ranking without it is still valid
    }
  };

  const failed = (what: string, error: unknown): void => {
    logger.warn(`skill hints: ${what} failed, serving the unchanged output`, { error: error instanceof Error ? error.message : String(error) });
  };

  return {
    async instructions(globs, profileTools) {
      try {
        if (globs.length === 0 || !(await enabled())) return undefined;
        const snapshot = deps.index.snapshot();
        if (snapshot.byUri.size === 0) return undefined;
        const ranked = buildRankedInstructions({
          visible: visibleSkills(deps.catalog, globs),
          snapshot,
          profileTools: new Set(profileTools),
          reads: await reads(),
          budget: deps.settings.instructionsBudget,
        });
        if (ranked === undefined) return undefined;
        for (const skill of ranked.described) deps.metrics?.skillHints?.inc({ surface: 'instructions', skill: skill.path });
        return ranked.text;
      } catch (error) {
        failed('instructions', error);
        return undefined;
      }
    },

    async pointers(globs, toolNames) {
      const none = new Map<string, string>();
      try {
        if (globs.length === 0 || toolNames.length === 0 || !(await enabled())) return none;
        const snapshot = deps.index.snapshot();
        if (snapshot.candidatesByTool.size === 0) return none;
        const visibleUris = new Set(visibleSkills(deps.catalog, globs).map((skill) => skill.uri));
        const lines = new Map<string, string>();
        const emitted = new Set<string>();
        for (const tool of toolNames) {
          const pointer = pointerFor(snapshot, tool, visibleUris, deps.settings.maxSkillsPerTool);
          if (pointer === undefined) continue;
          lines.set(tool, pointer.line);
          for (const skill of pointer.skills) emitted.add(skill.path);
        }
        for (const path of emitted) deps.metrics?.skillHints?.inc({ surface: 'tool', skill: path });
        return lines;
      } catch (error) {
        failed('pointers', error);
        return none;
      }
    },
  };
}
