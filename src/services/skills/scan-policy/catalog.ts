// Operator-facing descriptions of the shipped rules, shown in the Dockwatch panel. The rules themselves
// stay in `scan/index.ts`; a test keeps this list in step with them.

import type { Severity } from '../scan/index.js';

export interface BuiltinInfo {
  readonly id: string;
  /** Shipped severity (before any override). */
  readonly severity: Severity;
  readonly description: string;
}

export const BUILTIN_CATALOG: readonly BuiltinInfo[] = [
  { id: 'prompt-injection', severity: 'high', description: 'Instructions aimed at the agent: "ignore previous instructions", "you are now", "reveal the system prompt".' },
  { id: 'suspicious-unicode', severity: 'medium', description: 'Invisible or direction-changing Unicode (zero-width, bidi overrides, tag characters) that can hide text.' },
  { id: 'remote-shell', severity: 'critical', description: 'curl/wget piped straight into a shell.' },
  { id: 'sensitive-read', severity: 'high', description: 'Reads of ~/.ssh, .env files, private keys or credentials files.' },
  { id: 'base64-blob', severity: 'medium', description: 'Very long base64 blobs (also decoded and re-scanned).' },
  { id: 'destructive-shell', severity: 'critical', description: 'rm -rf /, mkfs, dd writing to a device.' },
  { id: 'exfil-url', severity: 'high', description: 'Paste/webhook hosts, or a raw IP address next to words like token, secret or api key.' },
];

/** Checks that are not regex rules and cannot be disabled or retuned. */
export const FIXED_CHECKS: ReadonlyArray<{ readonly id: string; readonly description: string }> = [
  { id: 'lifecycle-script', description: 'package.json install/prepare lifecycle scripts.' },
  { id: 'broad-allowed-tools', description: 'SKILL.md allowed-tools that grant wildcard or shell access.' },
  { id: 'archive-file', description: 'Archives bundled inside a skill.' },
  { id: 'binary-file', description: 'Binary files bundled inside a skill.' },
  { id: 'scan-error', description: 'A file the scanner could not read; the skill is held.' },
];
