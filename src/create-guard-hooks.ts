// Hooks of the MCP guard that are written in Rust (ADR 0022): masking of secrets in results (ADR 0021) and the passages that
// a reviewer should read first.

import { readFile } from 'node:fs/promises';
import type { ManifestProjection } from './contracts/internal/mcp-guard/subject.js';
import { createHooks, type HooksOptions } from './services/mcp-guard/adapters/hooks/index.js';
import type { Masking } from './services/mcp-guard/call-guard.js';
import { readFirst, type ReadFirst } from './services/mcp-guard/read-first.js';

interface Log {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
}

export interface GuardHooks {
  readonly masking: Masking;
  readonly readFirst: (manifest: ManifestProjection) => Promise<readonly ReadFirst[]>;
  close(): void;
}

/** One line per minute says enough about something that fails on every call. */
const QUIET_MS = 60_000;
const BLOCKED = 'a result with a secret in a known format is blocked';

/** The same variable as for sito itself. A list that can't be read must not keep the guard from masking. */
const LIST = 'SITO_ALWAYS_SECRET_FILE';
async function readNames(file: string | undefined, log: Log): Promise<string> {
  if (!file) return '';
  try { return await readFile(file, 'utf8'); } catch {
    log.warn('mcp guard cannot read the list of secrets', { variable: LIST, file });
    return '';
  }
}

export async function createGuardHooks(masks: () => Promise<boolean>, log: Log, options: HooksOptions = {}, now = Date.now): Promise<GuardHooks | undefined> {
  const hooks = createHooks({ ...options, names: options.names ?? await readNames(process.env[LIST], log) });
  try {
    const wrong = await hooks.check();
    if (wrong) log.warn('mcp guard skipped a part of the list of secrets', { variable: LIST, wrong: wrong.split('\n') });
  } catch (error) {
    hooks.close();
    log.warn('mcp guard has no hooks', { reason: error instanceof Error ? error.message : 'unknown', effect: `${BLOCKED}, and reviews don't say what to read first` });
    return undefined;
  }
  let last = Number.NEGATIVE_INFINITY;
  const warn = (message: string, fields: Record<string, unknown>): void => {
    if (now() - last < QUIET_MS) return;
    last = now();
    log.warn(message, fields);
  };
  return {
    masking: {
      masker: hooks,
      enabled: masks,
      onUnavailable: reason => warn('mcp guard could not mask', { reason, effect: BLOCKED }),
      onOutboundSecret: ({ subjectKey, count }) => log.info('mcp guard saw secrets in arguments', { subject: subjectKey, count }),
    },
    readFirst: manifest => readFirst(manifest, hooks),
    close: () => hooks.close(),
  };
}
