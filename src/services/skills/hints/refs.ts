// Deterministic tool references in a skill (ADR 0019, source 2): the
// frontmatter keys `tools` / `allowed-tools`, and `<namespace>__<tool>` tokens
// in the SKILL.md body. Nothing here guesses: a reference only counts once it
// matches a registry tool name exactly (globs only from frontmatter).

import { Minimatch } from 'minimatch';

import type { SkillRefs } from './types.js';

/** Body bytes read for references; a SKILL.md larger than this is only partly scanned. */
export const MAX_BODY_CHARS = 262_144;
/** Distinct references kept per skill, so a pathological body cannot grow the cache. */
const MAX_REFS = 512;

/** Brace expansions one frontmatter glob may produce; `{a,b}{a,b}...` past this is dropped. */
export const MAX_GLOB_EXPANSIONS = 64;

const GLOB_CHARS = /[*?[\]{}]/;
// Words are split on characters a tool name cannot contain, then each word is
// tested with an anchored pattern. A global regex over the whole body would
// backtrack quadratically on a long run of name characters without `__`
// (262,144 such characters took ~100 s and blocked the event loop).
const NOT_NAME_CHAR = /[^A-Za-z0-9_.-]+/;
const TOOL_WORD = /^[A-Za-z0-9][A-Za-z0-9_.-]*__[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const MCP_PREFIX = 'mcp__';

/**
 * The tool name in one body word, or undefined. Leading punctuation and a
 * sentence-ending dot or dash are dropped; a client-side `mcp__<server>__`
 * prefix is removed so `mcp__splicedock__vault__read` names `vault__read`.
 */
export function toolToken(word: string): string | undefined {
  if (!word.includes('__')) return undefined;
  const start = word.search(/[A-Za-z0-9]/);
  if (start < 0) return undefined;
  let token = word.slice(start).replace(/[.-]+$/, '');
  if (token.startsWith(MCP_PREFIX)) {
    const server = token.indexOf('__', MCP_PREFIX.length);
    if (server > MCP_PREFIX.length) token = token.slice(server + 2);
  }
  return TOOL_WORD.test(token) ? token : undefined;
}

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
  // A body past the scan limit is only partly read, so it counts as over the cap.
  let truncated = body.length > MAX_BODY_CHARS;
  for (const word of body.slice(0, MAX_BODY_CHARS).split(NOT_NAME_CHAR)) {
    const token = toolToken(word);
    if (token === undefined || exact.has(token)) continue;
    // Past the cap the scan cannot tell which tokens are tools, so the skill is
    // treated as over maxToolsPerSkill (links to none) rather than half-linked.
    if (exact.size >= MAX_REFS) { truncated = true; break; }
    exact.add(token);
  }
  if (globs.size > MAX_REFS) truncated = true;
  const refs = { exact: [...exact], globs: [...globs].slice(0, MAX_REFS) };
  return truncated ? { ...refs, truncated: true } : refs;
}

/** Longest frontmatter glob that is compiled at all. */
const MAX_GLOB_CHARS = 256;

/**
 * An upper bound on the brace expansions of `glob`, found in one linear pass:
 * the product over every `{...}` group of its own comma count plus one. It
 * overestimates nested groups, which only makes the check stricter.
 */
export function braceExpansionBound(glob: string): number {
  const commas: number[] = [];
  let bound = 1;
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '{') commas.push(0);
    else if (ch === ',' && commas.length > 0) commas[commas.length - 1] = (commas[commas.length - 1] ?? 0) + 1;
    else if (ch === '}' && commas.length > 0) {
      bound *= (commas.pop() ?? 0) + 1;
      if (bound > MAX_GLOB_EXPANSIONS) return bound;
    }
  }
  return bound;
}

/**
 * A compiled glob, or undefined when it is too long or its brace expansion is
 * larger than {@link MAX_GLOB_EXPANSIONS}. The bound is checked before
 * compiling: building a Minimatch for `{a,b}` repeated 18 times alone took
 * ~0.5 s, and matching it ~0.7 s per tool name.
 */
export function compileGlob(glob: string): Minimatch | undefined {
  if (glob.length > MAX_GLOB_CHARS || braceExpansionBound(glob) > MAX_GLOB_EXPANSIONS) return undefined;
  const matcher = new Minimatch(glob, { dot: true });
  return matcher.set.length > MAX_GLOB_EXPANSIONS ? undefined : matcher;
}

/** Registry tool names matched by the references: exact names, plus glob expansion. Sorted, unique. */
export function resolveRefs(refs: SkillRefs, toolNames: readonly string[]): string[] {
  const known = new Set(toolNames);
  const out = new Set<string>();
  for (const name of refs.exact) if (known.has(name)) out.add(name);
  for (const glob of refs.globs) {
    const matcher = compileGlob(glob);
    if (matcher === undefined) continue;
    for (const name of toolNames) if (matcher.match(name)) out.add(name);
  }
  return [...out].sort();
}
