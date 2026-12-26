// Masking of secrets in MCP results (ADR 0021): wires sito into the call guard, if this machine has it.

import type { Masking } from './services/mcp-guard/call-guard.js';
import { createSitoMasker, sitoVersion, type SitoOptions } from './services/mcp-guard/adapters/sito/index.js';

interface Log {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
}

/** One line per minute says enough about a program that fails on every call. */
const QUIET_MS = 60_000;

export async function createGuardMasking(enabled: () => Promise<boolean>, log: Log, options: SitoOptions = {}, now = Date.now): Promise<Masking | undefined> {
  const version = await sitoVersion(options);
  if (version === null) {
    log.warn('mcp guard cannot mask secrets', { reason: 'sito is not on the PATH', effect: 'a result with a secret in a known format is blocked' });
    return undefined;
  }
  log.info('mcp guard masks secrets', { sito: version });
  let last = Number.NEGATIVE_INFINITY;
  return {
    masker: createSitoMasker(options),
    enabled,
    onUnavailable: reason => {
      if (now() - last < QUIET_MS) return;
      last = now();
      log.warn('mcp guard could not mask', { reason, effect: 'a result with a secret in a known format is blocked' });
    },
    onOutboundSecret: ({ subjectKey, count }) => log.info('mcp guard saw secrets in arguments', { subject: subjectKey, count }),
  };
}
