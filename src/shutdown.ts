import type { Server } from 'node:http';
import { drainHttpServer, type Drainable, type DrainResult } from './common/http/drain.js';
import { logger } from './common/logger.js';

// How long SIGTERM waits for in-flight MCP requests before force-closing them.
// Keep it below the pod's terminationGracePeriodSeconds minus the preStop sleep.
const DEFAULT_DRAIN_TIMEOUT_MS = 25_000;

export function drainTimeoutMs(env: Readonly<Record<string, string | undefined>>): number {
  // An empty value means unset: Number('') is 0, which would skip the drain.
  const value = env['SPLICEDOCK_DRAIN_TIMEOUT_MS']?.trim();
  if (!value) return DEFAULT_DRAIN_TIMEOUT_MS;
  const raw = Number(value);
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_DRAIN_TIMEOUT_MS;
}

/** How long the admin API may finish its requests. A scan can wait for a model for minutes. */
const ADMIN_CLOSE_MS = 3_000;

interface AdminServer {
  readonly server: Omit<Drainable, 'close'>;
  close(): PromiseLike<unknown>;
}

export const closeAdminServer = (admin: AdminServer, timeoutMs = ADMIN_CLOSE_MS): Promise<DrainResult> => drainHttpServer({
  close: done => { void admin.close().then(() => done?.(), () => done?.()); },
  closeIdleConnections: () => admin.server.closeIdleConnections(),
  closeAllConnections: () => admin.server.closeAllConnections(),
}, timeoutMs);

export interface ShutdownDeps {
  readonly mcpServer: Server;
  readonly drainTimeoutMs: number;
  /** Stopped in order after the MCP server has drained; the store goes last. */
  readonly stops: readonly (() => unknown | Promise<unknown>)[];
}

/** Graceful shutdown. Order matters with several replicas behind one Service:
 *  first stop taking MCP traffic and let in-flight calls finish (they still
 *  need the store), then the admin API, then background work, the store last. */
export function registerShutdown(deps: ShutdownDeps): void {
  let shuttingDown = false;
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      if (shuttingDown) return;
      shuttingDown = true;
      (async () => {
        logger.info('shutting down', { signal });
        const drain = await drainHttpServer(deps.mcpServer, deps.drainTimeoutMs);
        logger.info('mcp server drained', { result: drain });
        // Each stop runs even when an earlier one fails, so the store still closes.
        for (const stop of deps.stops) {
          try {
            await stop();
          } catch (err) {
            logger.error('shutdown stop failed', { error: err instanceof Error ? err.message : String(err) });
          }
        }
      })().catch((err) => {
        logger.error('shutdown error', { error: err instanceof Error ? err.message : String(err) });
      }).finally(() => process.exit(0));
    });
  }
}
