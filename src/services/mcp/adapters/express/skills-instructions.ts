// Server `instructions` for the Skills extension (ADR 0012).
//
// Skills are pull-based: a client only sees one when it calls `skills/list`,
// `skills/get` or the `skills__*` fallback tools. A model that never looks
// does not know they exist. The `instructions` field of the `initialize`
// result reaches most clients' system prompt for free, so it carries one line
// naming the skills this profile can read. Names only: descriptions and bodies
// stay behind `skills__get`, because this text is paid for in every session.

import { logger } from '../../../../common/logger.js';
import { SkillError, SkillRegistryNotReadyError, type SkillListPage } from '../../../skills/base.js';

/** Upper bound on announced names; the rest are counted, not listed. */
export const MAX_ANNOUNCED_SKILLS = 40;

/** Defensive page ceiling so a misbehaving catalog cannot loop forever. */
const MAX_PAGES = 1_000;

/** The slice of the catalog this module reads. */
export interface SkillNameCatalog {
  list(profileGlobs: readonly string[], cursor?: string): SkillListPage;
}

/** Names come from SKILL.md frontmatter, which an upstream controls. */
function printable(name: string): string {
  return name.replace(/[^\x20-\x7E]/g, '').trim();
}

/**
 * The instructions line for one profile, or undefined when there is nothing
 * to announce (no skill globs, nothing visible, or a registry not yet scanned).
 * Never throws for a skills-core error: a connection must not fail to start
 * because the announcement could not be built.
 */
export function skillsInstructions(
  catalog: SkillNameCatalog,
  profileGlobs: readonly string[],
): string | undefined {
  if (profileGlobs.length === 0) return undefined;

  const names: string[] = [];
  try {
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result = catalog.list(profileGlobs, cursor);
      for (const skill of result.skills) {
        const name = printable(skill.frontmatter.name);
        if (name !== '') names.push(name);
      }
      cursor = result.nextCursor;
      if (cursor === undefined) break;
    }
  } catch (error) {
    // A cold registry is expected on the first connections; stay quiet.
    if (error instanceof SkillRegistryNotReadyError) return undefined;
    if (error instanceof SkillError) {
      logger.warn('skills: could not build the initialize instructions', { error: error.message });
      return undefined;
    }
    throw error;
  }

  if (names.length === 0) return undefined;
  const shown = names.slice(0, MAX_ANNOUNCED_SKILLS).join(', ');
  const rest = names.length - MAX_ANNOUNCED_SKILLS;
  const tail = rest > 0 ? ` (+${rest} more)` : '';
  return `Skills available to this profile: ${shown}${tail}. Call skills__list to see what each covers and skills__get to read one before starting work it matches.`;
}
