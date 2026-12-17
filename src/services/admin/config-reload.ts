import type { SplicedockConfig } from '../../config/types.js';

/** What the reloader needs from each reconfigurable service. */
export interface ConfigReloadTargets {
  readonly breaker: { reconfigure(next: SplicedockConfig['server']['breaker']): Promise<void> };
  readonly policy: { reconfigureDefaults(next: SplicedockConfig['policy_defaults']): void };
}

export interface ConfigReloadLog {
  info(message: string): void;
  warn(message: string, fields?: Record<string, unknown>): void;
}

export interface ConfigReloader {
  /** Re-reads the full config and applies breaker and policy_defaults. Never throws. */
  reload(): Promise<void>;
}

/** The whole config is loaded and validated before any service is touched; a refusal leaves all unchanged. */
export function createConfigReloader(
  load: () => SplicedockConfig,
  targets: ConfigReloadTargets,
  log: ConfigReloadLog,
): ConfigReloader {
  return {
    async reload() {
      try {
        const next = load();
        await targets.breaker.reconfigure(next.server.breaker);
        targets.policy.reconfigureDefaults(next.policy_defaults);
        log.info('breaker/policy_defaults configuration reloaded');
      } catch (err) {
        log.warn('breaker/policy_defaults reload refused', { error: err instanceof Error ? err.message : String(err) });
      }
    },
  };
}
