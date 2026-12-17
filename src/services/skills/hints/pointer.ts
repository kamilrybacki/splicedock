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

/**
 * The pointer for one tool: the best `maxSkills` linked skills that the profile
 * can see (the candidate list is already ranked), or undefined when none.
 */
export function pointerFor(
  snapshot: HintSnapshot,
  tool: string,
  visibleUris: ReadonlySet<string>,
  maxSkills: number,
): ToolPointer | undefined {
  const picked: HintedSkill[] = [];
  const names: string[] = [];
  for (const uri of snapshot.candidatesByTool.get(tool) ?? []) {
    if (picked.length >= maxSkills) break;
    const skill = visibleUris.has(uri) ? snapshot.byUri.get(uri) : undefined;
    const name = skill === undefined ? '' : hintName(skill.name);
    if (skill === undefined || name === '' || names.includes(name)) continue;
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
