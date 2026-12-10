// SKILL.md `allowed-tools` pre-approves tools for the model. An unrestricted
// shell grant hands the skill author the whole machine.
//
// The scanner core cannot parse YAML, so it receives the front matter that the
// source adapters already parsed with `parseSkillFrontmatter`.

import type { Finding } from './index.js';
import { excerpt, splitLines } from './text.js';

const BROAD = new Set(['Bash', 'Bash(*)', 'Bash(*:*)', '*']);
const KEYS = ['allowed-tools', 'allowed_tools', 'allowedTools'] as const;

/** Split a tool list on commas or whitespace that sit outside parentheses. */
function tokens(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(tokens);
  if (typeof value !== 'string') return [];
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of value) {
    if (char === '(') depth += 1;
    if (char === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (char === ',' || /\s/.test(char))) {
      if (current) out.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  if (current) out.push(current);
  return out;
}

export function allowedToolsFindings(frontmatter: unknown, skillMd: string | undefined): Finding[] {
  if (typeof frontmatter !== 'object' || frontmatter === null || Array.isArray(frontmatter)) return [];
  const record = frontmatter as Record<string, unknown>;
  const findings: Finding[] = [];
  for (const key of KEYS) {
    if (!(key in record)) continue;
    const broad = tokens(record[key]).filter(token => BROAD.has(token));
    if (broad.length === 0) continue;
    const lines = skillMd === undefined ? [] : splitLines(skillMd);
    const index = lines.findIndex(line => line.startsWith(`${key}:`));
    findings.push({
      ruleId: 'broad-allowed-tools',
      severity: 'high',
      file: 'SKILL.md',
      line: index === -1 ? 1 : index + 1,
      excerpt: excerpt(`${key}: ${broad.join(' ')}`),
    });
  }
  return findings;
}
