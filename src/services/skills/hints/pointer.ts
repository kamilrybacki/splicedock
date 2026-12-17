// "Related skills" pointer appended to tool descriptions (ADR 0019 section 2).
// The template is Splicedock's; only sanitized skill names are interpolated.

import type { McpToolDef } from '../../../contracts/internal/mcp/tool.js';

import { hintName } from './text.js';
import type { HintedSkill, HintSnapshot } from './types.js';

export interface ToolPointer {
  readonly line: string;
  /** The skills named in the line, for metrics. */
  readonly skills: readonly HintedSkill[];
}

/** What decides the order of a tool's linked skills for one profile. */
export interface PointerRanking {
  /** Tool names this profile can see; coverage counts linked tools inside it. */
  readonly profileTools: ReadonlySet<string>;
  /** Reads in the last 24 hours, by skill path. */
  readonly reads: ReadonlyMap<string, number>;
}

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Pinned first, then coverage of this profile's tools, then recent reads, then name and URI. */
export function rankForProfile(skills: readonly HintedSkill[], ranking: PointerRanking): HintedSkill[] {
  const coverage = new Map(skills.map((skill) => [skill.uri, skill.tools.filter((tool) => ranking.profileTools.has(tool)).length] as const));
  const reads = (skill: HintedSkill): number => ranking.reads.get(skill.path) ?? 0;
  return [...skills].sort((a, b) =>
    Number(b.pinned) - Number(a.pinned)
    || (coverage.get(b.uri) ?? 0) - (coverage.get(a.uri) ?? 0)
    || reads(b) - reads(a)
    || byName(a.name, b.name)
    || byName(a.uri, b.uri));
}

/**
 * The pointer for one tool: the best `maxSkills` linked skills that the profile
 * can see, ranked for that profile, or undefined when none.
 */
export function pointerFor(
  snapshot: HintSnapshot,
  tool: string,
  isVisible: (uri: string) => boolean,
  maxSkills: number,
  ranking: PointerRanking,
): ToolPointer | undefined {
  const candidates: HintedSkill[] = [];
  for (const uri of snapshot.candidatesByTool.get(tool) ?? []) {
    const skill = snapshot.byUri.get(uri);
    if (skill !== undefined && isVisible(uri)) candidates.push(skill);
  }
  const picked: HintedSkill[] = [];
  const names: string[] = [];
  for (const skill of rankForProfile(candidates, ranking)) {
    if (picked.length >= maxSkills) break;
    const name = hintName(skill.name);
    if (name === '' || names.includes(name)) continue;
    picked.push(skill);
    names.push(name);
  }
  if (picked.length === 0) return undefined;
  return {
    line: `Related skills: ${names.join(', ')}. Read one with skills__get before using this tool for that work.`,
    skills: picked,
  };
}

/** A copy of the tool definition with the pointer appended; the original is never touched. */
export function withPointer(tool: McpToolDef, line: string): McpToolDef {
  const base = tool.description ?? '';
  return { ...tool, description: base === '' ? line : `${base}\n\n${line}` };
}
