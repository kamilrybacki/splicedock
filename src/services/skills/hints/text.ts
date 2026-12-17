// Text hygiene for discovery hints (ADR 0019). Skill names and descriptions
// come from SKILL.md frontmatter; they reach the model only after these steps.

/** Longest skill name that may appear in a hint. */
export const MAX_NAME_CHARS = 64;
/** Longest description that may appear in the instructions block. */
export const MAX_DESCRIPTION_CHARS = 120;

// Unicode category C: controls, format characters (bidi overrides, zero-width
// and tag characters), surrogates, private use and unassigned code points.
const INVISIBLE = /\p{C}/gu;
// Line and paragraph separators, and every other kind of space, become a plain space.
const SPACES = /[\p{Zl}\p{Zp}\p{Zs}\r\n\t]+/gu;

/**
 * Visible text on one line, trimmed: letters of any script stay (a Polish or
 * Japanese description is kept), while line breaks become spaces and every
 * invisible or control character is dropped.
 */
export function printable(text: string): string {
  return text.replace(SPACES, ' ').replace(INVISIBLE, '').replace(/ {2,}/g, ' ').trim();
}

/** Cut at `max` UTF-16 units without leaving half of a surrogate pair at the end. */
function cut(text: string, max: number): string {
  const head = text.slice(0, max);
  const last = head.charCodeAt(head.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head;
}

/**
 * A skill name safe to put in model-visible text: printable ASCII only, at most
 * 64 characters. Names are validated at load time; this is a second fence.
 */
export function hintName(name: string): string {
  return cut(name.replace(/[^\x20-\x7E]/g, '').trim(), MAX_NAME_CHARS).trim();
}

/**
 * A one-line description: {@link printable}, then cut on a word boundary at or
 * before `max` characters (no ellipsis, so the length bound is exact).
 */
export function hintDescription(text: string, max: number = MAX_DESCRIPTION_CHARS): string {
  const flat = printable(text);
  if (flat.length <= max) return flat;
  const head = flat.slice(0, max + 1);
  const space = head.lastIndexOf(' ');
  // A single word longer than the cap has no boundary: hard cut.
  return (space > 0 ? head.slice(0, space) : cut(flat, max)).trim();
}
