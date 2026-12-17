// The request-facing side of discovery hints (ADR 0019): checks the runtime
// toggle, reads the index, and returns the instructions block and tool
// pointers. Every failure resolves to "no hint", which is today's output.

import { logger } from '../../../common/logger.js';
import type { MetricsPort } from '../../../contracts/outbound/metrics.js';

import { buildRankedInstructions, type VisibleSkill } from './instructions.js';
import type { SkillHintIndex } from './index.js';
import { pointerFor } from './pointer.js';
import type { HintLinkSource, SkillHintsSettings } from './types.js';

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
  readonly catalog: {
    /** Every skill the globs admit, in one pass. */
    visibleSkillRefs(globs: readonly string[]): readonly VisibleSkill[];
    /** Whether the globs admit this skill URI. */
    admitsUri(uri: string, globs: readonly string[]): boolean;
  };
  readonly usage?: { stats(): Promise<ReadonlyMap<string, { readonly reads24h: number }>> };
  readonly metrics?: Partial<Pick<MetricsPort, 'skillHints'>>;
  readonly now?: () => number;
  /** Longest a request waits for the index build before answering without hints. */
  readonly buildWaitMs?: number;
}

const USAGE_TTL_MS = 60_000;
/** After a failed usage read, wait this long before asking again. */
const USAGE_RETRY_MS = 10_000;
/** A request never waits longer than this for the first build; the build keeps running. */
export const BUILD_WAIT_MS = 2_000;

/** True when the index finished building within `ms`; false lets the request go out without hints. */
async function builtWithin(index: SkillHintIndex, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([index.ensureBuilt().then(() => true as const), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function createSkillHints(deps: SkillHintsDeps): SkillHintsPort {
  const now = deps.now ?? Date.now;
  const buildWaitMs = deps.buildWaitMs ?? BUILD_WAIT_MS;
  let usageCache: { readonly at: number; readonly reads: ReadonlyMap<string, number> } | undefined;

  const enabled = async (): Promise<boolean> => {
    try {
      return await deps.flags.isEnabled(deps.flagKey);
    } catch (error) {
      logger.warn('skill hints: could not read the toggle, treating hints as off', { error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  };

  const reads = async (): Promise<ReadonlyMap<string, number>> => {
    if (deps.usage === undefined) return new Map();
    if (usageCache !== undefined && now() - usageCache.at < USAGE_TTL_MS) return usageCache.reads;
    try {
      const stats = await deps.usage.stats();
      const fresh = new Map([...stats].map(([path, stat]) => [path, stat.reads24h] as const));
      usageCache = { at: now(), reads: fresh };
      return fresh;
    } catch (error) {
      // Usage only orders ties, so ranking without it is still valid. Keep the
      // last good numbers and back off instead of asking on every request.
      logger.warn('skill hints: could not read skill usage, ranking without fresh reads', { error: error instanceof Error ? error.message : String(error) });
      const kept = usageCache?.reads ?? new Map<string, number>();
      usageCache = { at: now() - USAGE_TTL_MS + USAGE_RETRY_MS, reads: kept };
      return kept;
    }
  };

  const failed = (what: string, error: unknown): void => {
    logger.warn(`skill hints: ${what} failed, serving the unchanged output`, { error: error instanceof Error ? error.message : String(error) });
  };

  return {
    async instructions(globs, profileTools) {
      try {
        if (globs.length === 0 || !(await enabled())) return undefined;
        if (!(await builtWithin(deps.index, buildWaitMs))) return undefined;
        const snapshot = deps.index.snapshot();
        if (snapshot.byUri.size === 0) return undefined;
        const ranked = buildRankedInstructions({
          visible: deps.catalog.visibleSkillRefs(globs),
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
        if (!(await builtWithin(deps.index, buildWaitMs))) return none;
        const snapshot = deps.index.snapshot();
        if (snapshot.candidatesByTool.size === 0) return none;
        const linkedTools = toolNames.filter((tool) => (snapshot.candidatesByTool.get(tool)?.length ?? 0) > 0);
        if (linkedTools.length === 0) return none;
        // Visibility is checked only for candidate skills, once each.
        const visibility = new Map<string, boolean>();
        const isVisible = (uri: string): boolean => {
          let seen = visibility.get(uri);
          if (seen === undefined) { seen = deps.catalog.admitsUri(uri, globs); visibility.set(uri, seen); }
          return seen;
        };
        const ranking = { profileTools: new Set(toolNames), reads: await reads() };
        const lines = new Map<string, string>();
        const emitted = new Set<string>();
        for (const tool of linkedTools) {
          const pointer = pointerFor(snapshot, tool, isVisible, deps.settings.maxSkillsPerTool, ranking);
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

/** One skill -> tool link as the admin skills page shows it. */
export interface SkillLinkView {
  readonly tool: string;
  readonly source: HintLinkSource;
}

/**
 * Linked tools per skill path, for the admin skills page. Undefined while the
 * toggle is off (nothing is built then) or when the lookup fails.
 */
export async function skillLinks(
  index: SkillHintIndex,
  flags: { isEnabled(key: string): Promise<boolean> },
  flagKey: string,
): Promise<ReadonlyMap<string, readonly SkillLinkView[]> | undefined> {
  try {
    if (!(await flags.isEnabled(flagKey))) return undefined;
    await index.ensureBuilt();
    const out = new Map<string, readonly SkillLinkView[]>();
    for (const skill of index.snapshot().byUri.values()) {
      out.set(skill.path, skill.tools.map((tool, i) => ({ tool, source: skill.linkSources[i] ?? 'reference' })));
    }
    return out;
  } catch (error) {
    logger.warn('skill hint links unavailable', { error: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}
