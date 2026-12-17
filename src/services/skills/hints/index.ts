// The hint index (ADR 0019): reads the served skills when hints are wanted,
// keeps their tool references, and hands out an immutable snapshot. Nothing is
// read while the toggle is off: a catalog change only marks the index stale,
// and the first request with hints on builds it (`ensureBuilt`). Request paths
// then call `snapshot()`, a map lookup unless the tool registry changed.

import { logger } from '../../../common/logger.js';

import { pinsOverflow } from './instructions.js';
import { buildSnapshot, matchesPath, type MappingInput } from './mapping.js';
import { extractRefs } from './refs.js';
import { EMPTY_SNAPSHOT, type HintSnapshot, type ServedSkill, type SkillHintsSettings, type SkillRefs } from './types.js';

/** What the index needs from the skill registry. */
export interface HintSkillSource {
  /** Plain copies of every served skill. */
  servedSkills(): readonly ServedSkill[];
  /** SKILL.md text, digest-verified by the registry. */
  readSkillMd(uri: string): Promise<string>;
  /** Fires after the served set changed (scan, review decision, withdrawal). Returns an unsubscribe. */
  onCatalogChanged(listener: () => void): () => void;
}

export interface SkillHintIndexOptions {
  readonly source: HintSkillSource;
  /** Every tool name in the tool registry (not profile-filtered). */
  readonly toolNames: () => readonly string[];
  /**
   * A number that changes whenever the tool set changes; the snapshot cache is
   * keyed on it so a request never joins every tool name. Without it the
   * names themselves are the key.
   */
  readonly toolRevision?: () => number;
  readonly settings: SkillHintsSettings;
}

/** Only operator-curated, first-party skills are described or linked. */
export function isEligible(skill: ServedSkill): boolean {
  return skill.origin === 'operator' && !skill.thirdParty;
}

const READ_BATCH = 8;

export class SkillHintIndex {
  private inputs: readonly MappingInput[] = [];
  private cached: { readonly key: string; readonly snapshot: HintSnapshot } | undefined;
  private generation = 0;
  private unsubscribe: (() => void) | undefined;
  private building: Promise<void> = Promise.resolve();
  /** Set by the first request with hints on; until then nothing is read. */
  private wanted = false;
  private stale = true;
  /** Extracted references by skill URI, reused while SKILL.md's digest is unchanged. */
  private refCache = new Map<string, { readonly digest: string; readonly refs: SkillRefs }>();
  private warnedPins = false;
  /** `path\0count` already reported as over the cap, so a tool-set change does not repeat the line. */
  private reportedOverCap = new Set<string>();

  constructor(private readonly options: SkillHintIndexOptions) {}

  /** Subscribe to catalog changes. Checks the pin budget now; builds only once hints are wanted. */
  start(): void {
    if (this.unsubscribe !== undefined) return;
    this.unsubscribe = this.options.source.onCatalogChanged(() => {
      this.stale = true;
      this.warnPinOverflow();
      if (this.wanted) void this.rebuild();
    });
    this.warnPinOverflow();
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.generation += 1;
    // A stopped index reads nothing again until a request wants hints after a restart.
    this.wanted = false;
    this.stale = true;
  }

  /** Marks hints as wanted and builds if the index is stale; resolves when the current build finished. */
  ensureBuilt(): Promise<void> {
    this.wanted = true;
    if (this.stale) void this.rebuild();
    return this.building;
  }

  /** Resolves when the build in flight (if any) finished; for tests. */
  settled(): Promise<void> { return this.building; }

  /** Re-read the served set. Never throws; a failed build leaves no hints rather than stale ones. */
  rebuild(): Promise<void> {
    const generation = ++this.generation;
    this.stale = false;
    const run = this.read(generation);
    this.building = run;
    return run;
  }

  private async read(generation: number): Promise<void> {
    let next: MappingInput[] = [];
    try {
      const eligible = this.options.source.servedSkills().filter(isEligible);
      for (let start = 0; start < eligible.length; start += READ_BATCH) {
        // A newer build started: stop reading, it owns the result.
        if (generation !== this.generation) return;
        const batch = eligible.slice(start, start + READ_BATCH);
        const rows = await Promise.all(batch.map((skill) => this.inputFor(skill)));
        next = [...next, ...rows];
      }
    } catch (error) {
      logger.warn('skill hints: could not build the index', { error: error instanceof Error ? error.message : String(error) });
      next = [];
    }
    if (generation !== this.generation) return;
    const live = new Set(next.map((input) => input.skill.uri));
    this.refCache = new Map([...this.refCache].filter(([uri]) => live.has(uri)));
    this.inputs = next;
    this.cached = undefined;
  }

  private async inputFor(skill: ServedSkill): Promise<MappingInput> {
    const hit = this.refCache.get(skill.uri);
    if (skill.skillMdDigest !== '' && hit?.digest === skill.skillMdDigest) return { skill, refs: hit.refs };
    let body = '';
    try {
      body = await this.options.source.readSkillMd(skill.uri);
    } catch (error) {
      // Path and message only; skill content is never logged.
      logger.warn('skill hints: could not read SKILL.md, using frontmatter only', {
        skill_path: skill.path,
        error: error instanceof Error ? error.message : String(error),
      });
      return { skill, refs: extractRefs(skill.frontmatter, body) };
    }
    const refs = extractRefs(skill.frontmatter, body);
    if (skill.skillMdDigest !== '') this.refCache.set(skill.uri, { digest: skill.skillMdDigest, refs });
    return { skill, refs };
  }

  /**
   * Pins that cannot all be described inside the budget: warn once per process.
   * Uses frontmatter only, so it runs at load time without reading any SKILL.md.
   */
  private warnPinOverflow(): void {
    if (this.warnedPins) return;
    try {
      const { pin, instructionsBudget } = this.options.settings;
      if (pin.length === 0) return;
      const candidates = this.options.source.servedSkills().filter(isEligible).map((skill) => ({
        name: skill.name,
        description: skill.description,
        pinned: pin.some((glob) => matchesPath(skill.path, glob)),
      }));
      if (!pinsOverflow(candidates, instructionsBudget)) return;
      this.warnedPins = true;
      logger.warn('skill hints: pinned skills exceed the instructions budget, the extra pins are listed by name only', {
        budget: instructionsBudget,
      });
    } catch (error) {
      logger.warn('skill hints: could not check the pin budget', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private reportOverCap(path: string, count: number): void {
    const key = `${path}\0${count}`;
    if (this.reportedOverCap.has(key)) return;
    this.reportedOverCap = new Set([...this.reportedOverCap, key]);
    logger.info('skill hints: skill references too many tools, linking none', { skill_path: path, references: count });
  }

  /** The current mapping, re-resolved only when the tool set changed. Never throws. */
  snapshot(): HintSnapshot {
    if (this.inputs.length === 0) return EMPTY_SNAPSHOT;
    try {
      const revision = this.options.toolRevision;
      let toolNames: readonly string[] | undefined;
      const key = revision !== undefined ? `r${revision()}` : (toolNames = this.options.toolNames()).join('\n');
      if (this.cached?.key === key) return this.cached.snapshot;
      const snapshot = buildSnapshot(this.inputs, {
        toolNames: toolNames ?? this.options.toolNames(),
        settings: this.options.settings,
        onOverCap: (path, count) => this.reportOverCap(path, count),
      });
      this.cached = { key, snapshot };
      return snapshot;
    } catch (error) {
      logger.warn('skill hints: could not resolve the mapping', { error: error instanceof Error ? error.message : String(error) });
      return EMPTY_SNAPSHOT;
    }
  }
}
