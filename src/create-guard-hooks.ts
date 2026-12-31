// Hooks of the MCP guard that are written in Rust (ADR 0022): masking of secrets in results (ADR 0021), the passages that a
// reviewer should read first (ADR 0023), and which tools change something (ADR 0024).

import { readFile } from 'node:fs/promises';
import { quietly } from './common/quiet-warnings.js';
import type { ManifestProjection } from './contracts/internal/mcp-guard/subject.js';
import type { ChangeReader } from './contracts/outbound/change-reader.js';
import { createHooks, type HooksOptions } from './services/mcp-guard/adapters/hooks/index.js';
import type { Masking } from './services/mcp-guard/call-guard.js';
import type { NewText } from './services/mcp-guard/changes.js';
import { readFirst, type ReadFirst } from './services/mcp-guard/read-first.js';

interface Log {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
}

export interface GuardHooks {
  readonly masking: Masking;
  readonly readFirst: (manifest: ManifestProjection, added?: NewText) => Promise<readonly ReadFirst[]>;
  readonly changeReader: ChangeReader;
  close(): void;
}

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
  const warn = quietly((message, fields) => log.warn(message, fields), now);
  const hooks = createHooks({
    onWithoutModel: reason => warn('mcp guard read a server without the language model', { reason, effect: 'the small network alone picked what to read first' }),
    ...options, names: options.names ?? await readNames(process.env[LIST], log),
  });
  try {
    const wrong = await hooks.check();
    if (wrong) log.warn('mcp guard skipped a part of the list of secrets', { variable: LIST, wrong: wrong.split('\n') });
  } catch (error) {
    hooks.close();
    log.warn('mcp guard has no hooks', { reason: error instanceof Error ? error.message : 'unknown', effect: `${BLOCKED}, reviews don't say what to read first, and every new tool counts as one that changes something` });
    return undefined;
  }
  return {
    masking: {
      masker: hooks,
      enabled: masks,
      onUnavailable: reason => warn('mcp guard could not mask', { reason, effect: BLOCKED }),
      onOutboundSecret: ({ subjectKey, count }) => log.info('mcp guard saw secrets in arguments', { subject: subjectKey, count }),
    },
    readFirst: (manifest, added) => readFirst(manifest, hooks, added),
    changeReader: hooks,
    close: () => hooks.close(),
  };
}
