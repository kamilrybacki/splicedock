// The hint index (ADR 0019): reads the served skills when the catalog changes,
// keeps their tool references, and hands out an immutable snapshot. Request
// paths only call `snapshot()`, which is a map lookup unless the registry's
// tool set changed since the last call.

import { logger } from '../../../common/logger.js';

import { buildSnapshot, type MappingInput } from './mapping.js';
import { pinsOverflow } from './instructions.js';
import { extractRefs } from './refs.js';
import { EMPTY_SNAPSHOT, type HintSnapshot, type ServedSkill, type SkillHintsSettings } from './types.js';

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
  readonly settings: SkillHintsSettings;
  /**
   * First path segments whose skills are never eligible: upstream-proxied
   * skills are third-party content, even though they carry no agent origin.
   */
  readonly untrustedNamespaces?: readonly string[];
}

const READ_BATCH = 8;

export class SkillHintIndex {
  private inputs: readonly MappingInput[] = [];
  private cached: { readonly fingerprint: string; readonly snapshot: HintSnapshot } | undefined;
  private generation = 0;
  private unsubscribe: (() => void) | undefined;
  private building: Promise<void> = Promise.resolve();
  private warnedPins = false;

  constructor(private readonly options: SkillHintIndexOptions) {}

  /** Subscribe to catalog changes and build once for the scan that already ran. */
  start(): void {
    if (this.unsubscribe !== undefined) return;
    this.unsubscribe = this.options.source.onCatalogChanged(() => { void this.rebuild(); });
    void this.rebuild();
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.generation += 1;
  }

  /** Resolves when the build in flight (if any) finished; for tests and startup. */
  settled(): Promise<void> { return this.building; }

  private eligible(skill: ServedSkill): boolean {
    const namespace = skill.path.split('/')[0] ?? '';
    return skill.origin === 'operator' && !(this.options.untrustedNamespaces ?? []).includes(namespace);
  }

  /** Re-read the served set. Never throws; a failed build leaves no hints rather than stale ones. */
  rebuild(): Promise<void> {
    const generation = ++this.generation;
    const run = this.read(generation);
    this.building = run;
    return run;
  }

  private async read(generation: number): Promise<void> {
    let next: MappingInput[] = [];
    try {
      const eligible = this.options.source.servedSkills().filter((skill) => this.eligible(skill));
      for (let start = 0; start < eligible.length; start += READ_BATCH) {
        const batch = eligible.slice(start, start + READ_BATCH);
        const rows = await Promise.all(batch.map((skill) => this.inputFor(skill)));
        next = [...next, ...rows];
      }
    } catch (error) {
      logger.warn('skill hints: could not build the index', { error: error instanceof Error ? error.message : String(error) });
      next = [];
    }
    // A newer build started while this one was reading: it owns the result.
    if (generation !== this.generation) return;
    this.inputs = next;
    this.cached = undefined;
  }

  private async inputFor(skill: ServedSkill): Promise<MappingInput> {
    let body = '';
    try {
      body = await this.options.source.readSkillMd(skill.uri);
    } catch (error) {
      // Path and message only; skill content is never logged.
      logger.warn('skill hints: could not read SKILL.md, using frontmatter only', {
        skill_path: skill.path,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return { skill, refs: extractRefs(skill.frontmatter, body) };
  }

  /** Pins that cannot all be described inside the budget: warn once per process. */
  private warnPinOverflow(snapshot: HintSnapshot): void {
    if (this.warnedPins || !pinsOverflow(snapshot, this.options.settings.instructionsBudget)) return;
    this.warnedPins = true;
    logger.warn('skill hints: pinned skills exceed the instructions budget, the extra pins are listed by name only', {
      budget: this.options.settings.instructionsBudget,
    });
  }

  /** The current mapping, re-resolved only when the tool set changed. Never throws. */
  snapshot(): HintSnapshot {
    if (this.inputs.length === 0) return EMPTY_SNAPSHOT;
    try {
      const toolNames = this.options.toolNames();
      const fingerprint = toolNames.join('\n');
      if (this.cached?.fingerprint === fingerprint) return this.cached.snapshot;
      const snapshot = buildSnapshot(this.inputs, {
        toolNames,
        settings: this.options.settings,
        onOverCap: (path, count) => logger.info('skill hints: skill references too many tools, linking none', { skill_path: path, references: count }),
      });
      this.cached = { fingerprint, snapshot };
      this.warnPinOverflow(snapshot);
      return snapshot;
    } catch (error) {
      logger.warn('skill hints: could not resolve the mapping', { error: error instanceof Error ? error.message : String(error) });
      return EMPTY_SNAPSHOT;
    }
  }
}
