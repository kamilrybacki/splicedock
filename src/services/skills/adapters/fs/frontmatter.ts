// SKILL.md frontmatter parsing for the filesystem SkillSource adapter.
//
// The frontmatter block is the leading `---` ... `---` at the top of SKILL.md.
// It is parsed to a plain object with js-yaml's JSON schema so values keep their
// on-disk types (no Date coercion) and unexpected keys pass through untouched;
// the core registry validates the required `name`/`description` fields.

import * as yaml from 'js-yaml';

const DELIMITER = '---';

/**
 * Parse the YAML frontmatter of a SKILL.md body. Returns the object it holds,
 * or `undefined` when the block is missing, unterminated, invalid YAML, or not
 * a mapping. A leading BOM and CRLF line endings are accepted.
 */
export function parseSkillFrontmatter(source: string): Record<string, unknown> | undefined {
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trimEnd() !== DELIMITER) return undefined;

  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === DELIMITER);
  if (end === -1) return undefined;

  const body = lines.slice(1, end).join('\n');
  let value: unknown;
  try {
    value = yaml.load(body, { schema: yaml.JSON_SCHEMA, json: true });
  } catch {
    return undefined;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}
