// Text hygiene for discovery hints (ADR 0019). Skill names and descriptions
// come from SKILL.md frontmatter; they reach the model only after these steps.

/** Longest skill name that may appear in a hint. */
export const MAX_NAME_CHARS = 64;
/** Longest description that may appear in the instructions block. */
export const MAX_DESCRIPTION_CHARS = 120;

/** Printable ASCII only, trimmed. Everything else (newlines, controls, non-ASCII) is dropped. */
export function printable(text: string): string {
  return text.replace(/[^\x20-\x7E]/g, '').trim();
}

/** A skill name safe to put in model-visible text: printable, at most 64 characters. */
export function hintName(name: string): string {
  return printable(name).slice(0, MAX_NAME_CHARS).trim();
}

/**
 * A one-line description: newlines become spaces, non-printable characters are
 * dropped, whitespace collapses, and the cut lands on a word boundary at or
 * before `max` characters (no ellipsis, so the length bound is exact).
 */
export function hintDescription(text: string, max: number = MAX_DESCRIPTION_CHARS): string {
  const flat = printable(text.replace(/[\r\n\t]+/g, ' ')).replace(/ {2,}/g, ' ');
  if (flat.length <= max) return flat;
  const head = flat.slice(0, max + 1);
  const cut = head.lastIndexOf(' ');
  // A single word longer than the cap has no boundary: hard cut.
  return (cut > 0 ? head.slice(0, cut) : flat.slice(0, max)).trim();
}
