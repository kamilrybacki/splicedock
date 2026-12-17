// Skill -> tool links (ADR 0019 section 1). Pure: given the eligible skills,
// their extracted references and the registry's tool names, produce an
// immutable snapshot. Operator overrides decide; references fill in.

import { minimatch } from 'minimatch';

import { resolveRefs } from './refs.js';
import type { HintedSkill, HintLinkSource, HintSnapshot, ServedSkill, SkillHintsSettings, SkillRefs } from './types.js';

export interface MappingInput {
  readonly skill: ServedSkill;
  readonly refs: SkillRefs;
}

export interface MappingOptions {
  readonly toolNames: readonly string[];
  readonly settings: SkillHintsSettings;
  /** Called with the skill path and the reference count when a skill is over the cap (never content). */
  readonly onOverCap?: (path: string, count: number) => void;
}

export const matchesPath = (path: string, glob: string): boolean => glob !== '' && minimatch(path, glob, { dot: true });

function expand(patterns: readonly string[], toolNames: readonly string[]): string[] {
  const out = new Set<string>();
  for (const pattern of patterns) {
    for (const name of toolNames) if (name === pattern || minimatch(name, pattern, { dot: true })) out.add(name);
  }
  return [...out].sort();
}

/**
 * Precedence: `detach` is applied first, so a tool the operator detached never
 * counts toward the cap; the remaining references are then capped (a skill over
 * `maxToolsPerSkill` references, or whose scan was truncated, links to none).
 * Every matching override's `attach` always stays, even past the cap, and ranks
 * ahead of references; references only fill the slots the overrides leave.
 */
function linksFor(input: MappingInput, options: MappingOptions): { tools: string[]; sources: HintLinkSource[] } {
  const { skill, refs } = input;
  const { settings, toolNames } = options;
  const matching = settings.overrides.filter((o) => matchesPath(skill.path, o.skill));
  const detached = new Set(expand(matching.flatMap((o) => o.detach), toolNames));
  const attached = expand(matching.flatMap((o) => o.attach), toolNames).filter((tool) => !detached.has(tool));
  let referenced = resolveRefs(refs, toolNames).filter((tool) => !detached.has(tool) && !attached.includes(tool));
  if (refs.truncated === true || referenced.length > settings.maxToolsPerSkill) {
    options.onOverCap?.(skill.path, referenced.length);
    referenced = [];
  }
  const free = Math.max(0, settings.maxToolsPerSkill - attached.length);
  const linked: [string, HintLinkSource][] = [
    ...attached.map((tool) => [tool, 'override'] as [string, HintLinkSource]),
    ...referenced.slice(0, free).map((tool) => [tool, 'reference'] as [string, HintLinkSource]),
  ];
  return { tools: linked.map(([tool]) => tool), sources: linked.map(([, source]) => source) };
}

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function buildSnapshot(inputs: readonly MappingInput[], options: MappingOptions): HintSnapshot {
  const hinted: HintedSkill[] = inputs.map((input) => {
    const { skill } = input;
    const links = linksFor(input, options);
    return {
      path: skill.path,
      uri: skill.uri,
      name: skill.name,
      description: skill.description,
      pinned: options.settings.pin.some((glob) => matchesPath(skill.path, glob)),
      tools: links.tools,
      linkSources: links.sources,
    };
  });
  const rank = (a: HintedSkill, b: HintedSkill): number =>
    Number(b.pinned) - Number(a.pinned) || b.tools.length - a.tools.length || byName(a.name, b.name) || byName(a.uri, b.uri);

  const byUri = new Map(hinted.map((skill) => [skill.uri, skill] as const));
  const perTool = new Map<string, HintedSkill[]>();
  for (const skill of hinted) {
    for (const tool of skill.tools) perTool.set(tool, [...(perTool.get(tool) ?? []), skill]);
  }
  const candidatesByTool = new Map(
    [...perTool].map(([tool, skills]) => [tool, [...skills].sort(rank).map((skill) => skill.uri)] as const),
  );
  return { byUri, candidatesByTool };
}
