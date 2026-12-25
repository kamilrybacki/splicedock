import { logger, isLevel, isLogFormat, type Level, type LogFormat } from './common/logger.js';

/** The only place that interprets these process environment variables for the services. */
export type Env = Readonly<Record<string, string | undefined>>;

/** APPROVAL_TTL_SEC: whole seconds above 0, returned as ms; anything else means "use config". */
export function approvalTtlMsFromEnv(env: Env): number | undefined {
  const raw = env['APPROVAL_TTL_SEC']?.trim() ?? '';
  const ms = /^\d+$/.test(raw) ? Number(raw) * 1000 : 0;
  return ms > 0 && Number.isSafeInteger(ms) ? ms : undefined;
}

/** SPLICEDOCK_GRANTS=1 enables approval grants. */
export function grantsEnabledFromEnv(env: Env): boolean {
  return env['SPLICEDOCK_GRANTS'] === '1';
}

const K8S_NAMESPACE = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
/**
 * SPLICEDOCK_GRANT_NAMESPACES (ADR 0010): comma-separated exact namespace names in
 * which standing grants may form and match. Unset or empty means none (default-deny).
 * Entries are trimmed; empty ones are dropped; invalid ones are rejected with a warning.
 */
export function grantNamespacesFromEnv(env: Env): string[] {
  const valid: string[] = [];
  for (const entry of (env['SPLICEDOCK_GRANT_NAMESPACES'] ?? '').split(',').map(e => e.trim()).filter(Boolean)) {
    if (K8S_NAMESPACE.test(entry)) { if (!valid.includes(entry)) valid.push(entry); }
    else logger.warn('SPLICEDOCK_GRANT_NAMESPACES: ignoring invalid namespace name', { entry });
  }
  return valid;
}

/** SPLICEDOCK_LOG_LEVEL (debug|info|warn|error). Overrides observability.logging.level; invalid values are ignored. */
export function logLevelFromEnv(env: Env): Level | undefined {
  const raw = env['SPLICEDOCK_LOG_LEVEL']?.trim().toLowerCase();
  return isLevel(raw) ? raw : undefined;
}

/** SPLICEDOCK_LOG_FORMAT (json|pretty). Overrides observability.logging.format; invalid values are ignored. */
export function logFormatFromEnv(env: Env): LogFormat | undefined {
  const raw = env['SPLICEDOCK_LOG_FORMAT']?.trim().toLowerCase();
  return isLogFormat(raw) ? raw : undefined;
}
