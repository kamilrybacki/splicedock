// package.json lifecycle scripts run on install, without anyone invoking the skill.

import type { Finding } from './index.js';
import { excerpt, splitLines } from './text.js';

const LIFECYCLE = ['preinstall', 'install', 'postinstall', 'prepare'] as const;

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function lifecycleFindings(path: string, content: string): Finding[] {
  if (basename(path) !== 'package.json') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return [];
  }
  if (typeof parsed !== 'object' || parsed === null) return [];
  const scripts = (parsed as { scripts?: unknown }).scripts;
  if (typeof scripts !== 'object' || scripts === null || Array.isArray(scripts)) return [];
  const lines = splitLines(content);
  const findings: Finding[] = [];
  for (const name of LIFECYCLE) {
    if (!Object.prototype.hasOwnProperty.call(scripts, name)) continue;
    const value = (scripts as Record<string, unknown>)[name];
    const index = lines.findIndex(line => line.includes(`"${name}"`));
    findings.push({
      ruleId: 'lifecycle-script',
      severity: 'high',
      file: path,
      line: index === -1 ? 1 : index + 1,
      excerpt: excerpt(`${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`),
    });
  }
  return findings;
}
