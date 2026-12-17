// Shared types for skill discovery hints (ADR 0019).

import type { SkillOrigin } from '../types.js';

/** One served skill as the hint index sees it. Plain data; never a registry object. */
export interface ServedSkill {
  readonly path: string;
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly origin: SkillOrigin;
  /** Frontmatter copy; the extractor reads `tools` and `allowed-tools`. */
  readonly frontmatter: Readonly<Record<string, unknown>>;
}

/** Tool references found in a skill: exact names and globs, not yet matched to the registry. */
export interface SkillRefs {
  readonly exact: readonly string[];
  readonly globs: readonly string[];
}

/** Tuning and operator overrides; every field has a default. */
export interface SkillHintsSettings {
  readonly maxToolsPerSkill: number;
  readonly maxSkillsPerTool: number;
  readonly instructionsBudget: number;
  readonly pin: readonly string[];
  readonly overrides: readonly SkillHintOverride[];
}

export interface SkillHintOverride {
  readonly skill: string;
  readonly attach: readonly string[];
  readonly detach: readonly string[];
}

export const DEFAULT_HINT_SETTINGS: SkillHintsSettings = {
  maxToolsPerSkill: 12,
  maxSkillsPerTool: 3,
  instructionsBudget: 1500,
  pin: [],
  overrides: [],
};

/** Fills defaults for a partial config; never mutates the input. */
export function hintSettings(partial?: Partial<{
  maxToolsPerSkill: number;
  maxSkillsPerTool: number;
  instructionsBudget: number;
  pin: readonly string[];
  overrides: readonly Partial<SkillHintOverride>[];
}>): SkillHintsSettings {
  return {
    maxToolsPerSkill: partial?.maxToolsPerSkill ?? DEFAULT_HINT_SETTINGS.maxToolsPerSkill,
    maxSkillsPerTool: partial?.maxSkillsPerTool ?? DEFAULT_HINT_SETTINGS.maxSkillsPerTool,
    instructionsBudget: partial?.instructionsBudget ?? DEFAULT_HINT_SETTINGS.instructionsBudget,
    pin: [...(partial?.pin ?? [])],
    overrides: (partial?.overrides ?? []).map((o) => ({
      skill: o.skill ?? '',
      attach: [...(o.attach ?? [])],
      detach: [...(o.detach ?? [])],
    })),
  };
}

/** One eligible skill with its resolved tool links. */
export interface HintedSkill {
  readonly path: string;
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly pinned: boolean;
  /** Linked registry tool names, sorted. */
  readonly tools: readonly string[];
}

/** Immutable result of one index build. */
export interface HintSnapshot {
  readonly byUri: ReadonlyMap<string, HintedSkill>;
  /** Per tool: linked skill URIs, best first (pinned, coverage, name). Not yet capped. */
  readonly candidatesByTool: ReadonlyMap<string, readonly string[]>;
}

export const EMPTY_SNAPSHOT: HintSnapshot = { byUri: new Map(), candidatesByTool: new Map() };
