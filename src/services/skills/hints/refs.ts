// Deterministic tool references in a skill (ADR 0019, source 2): the
// frontmatter keys `tools` / `allowed-tools`, and `<namespace>__<tool>` tokens
// in the SKILL.md body. Nothing here guesses: a reference only counts once it
// matches a registry tool name exactly (globs only from frontmatter).

import { minimatch } from 'minimatch';

import type { SkillRefs } from './types.js';

/** Body bytes read for references; a SKILL.md larger than this is only partly scanned. */
export const MAX_BODY_CHARS = 262_144;
/** Distinct references kept per skill, so a pathological body cannot grow the cache. */
const MAX_REFS = 512;

const GLOB_CHARS = /[*?[\]{}]/;
const TOOL_TOKEN = /[A-Za-z0-9][A-Za-z0-9_.-]*__[A-Za-z0-9_][A-Za-z0-9_.-]*/g;

/** Frontmatter list: an array of strings, or one string split on commas and whitespace. */
function listOf(value: unknown): string[] {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,\s]+/) : [];
  return items.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter((item) => item !== '');
}

export function extractRefs(frontmatter: Readonly<Record<string, unknown>>, body: string): SkillRefs {
  const exact = new Set<string>();
  const globs = new Set<string>();
  for (const key of ['tools', 'allowed-tools']) {
    for (const item of listOf(frontmatter[key])) {
      (GLOB_CHARS.test(item) ? globs : exact).add(item);
    }
  }
  let truncated = false;
  for (const match of body.slice(0, MAX_BODY_CHARS).matchAll(TOOL_TOKEN)) {
    // A sentence-ending dot or a trailing dash is punctuation, not part of the name.
    const token = match[0].replace(/[.-]+$/, '');
    if (exact.has(token)) continue;
    // Past the cap the scan cannot tell which tokens are tools, so the skill is
    // treated as over maxToolsPerSkill (links to none) rather than half-linked.
    if (exact.size >= MAX_REFS) { truncated = true; break; }
    exact.add(token);
  }
  if (globs.size > MAX_REFS) truncated = true;
  const refs = { exact: [...exact], globs: [...globs].slice(0, MAX_REFS) };
  return truncated ? { ...refs, truncated: true } : refs;
}

/** Registry tool names matched by the references: exact names, plus glob expansion. Sorted, unique. */
export function resolveRefs(refs: SkillRefs, toolNames: readonly string[]): string[] {
  const known = new Set(toolNames);
  const out = new Set<string>();
  for (const name of refs.exact) if (known.has(name)) out.add(name);
  for (const glob of refs.globs) {
    for (const name of toolNames) if (minimatch(name, glob, { dot: true })) out.add(name);
  }
  return [...out].sort();
}
