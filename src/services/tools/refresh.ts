import type { MetricsPort } from '../../contracts/outbound/metrics.js';
import type { PodAddressResolver, UpstreamToolLister, UpstreamToolListerFactory } from '../../contracts/outbound/upstreams/discovery.js';
import type { McpProxyToolConfig } from '../../config/types.js';
import type { ToolRegistry } from './registry.js';

/** Minimal logger interface compatible with the project's custom logger. */
interface RefreshLogger {
  warn(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

/**
 * Longest a caller waits for the servers. One that does not answer must not hold up the start of
 * the gateway or an admin request. Its check goes on, and its tools appear when it answers.
 */
const PATIENCE_MS = 10_000;

/** The check that runs on an upstream, and the one that was asked for meanwhile. */
interface Check {
  readonly since: number;
  running: Promise<void>;
  next?: Promise<void>;
}

export class ToolRefreshService {
  private timer?: ReturnType<typeof setInterval>;
  private readonly checks = new Map<McpProxyToolConfig, Check>();

  constructor(
    private readonly configs: McpProxyToolConfig[],
    private readonly registry: Pick<ToolRegistry, 'replaceToolsForUpstream'>,
    private readonly resolver: PodAddressResolver,
    private readonly metrics: Pick<MetricsPort, 'refreshSuccess' | 'refreshFailures'>,
    private readonly logger: RefreshLogger,
    private readonly intervalMs: number,
    private readonly openUpstream: UpstreamToolListerFactory,
    private readonly patienceMs = PATIENCE_MS,
  ) {}

  /** Check every upstream, all at the same time. */
  async probeOnce(): Promise<void> {
    await this.refresh(this.configs);
  }

  /** Discover one upstream now (used when an upstream is added or edited at runtime). */
  async refreshOne(cfg: McpProxyToolConfig): Promise<void> {
    await this.refresh([cfg]);
  }

  /** Resolves when the upstreams have been checked, at the latest after `patienceMs`. */
  private async refresh(configs: readonly McpProxyToolConfig[]): Promise<void> {
    const work = configs.map((cfg) => {
      const earlier = this.checks.get(cfg);
      const check = this.check(cfg);
      // Somebody has waited for this one long enough already.
      return earlier && Date.now() - earlier.since >= this.patienceMs ? undefined : check;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const patience = new Promise<'over'>((resolve) => { timer = setTimeout(() => resolve('over'), this.patienceMs); });
    const end = await Promise.race([Promise.all(work), patience]).finally(() => clearTimeout(timer));
    if (end !== 'over') return;
    for (const { name } of configs.filter((cfg) => this.checks.has(cfg))) {
      this.logger.warn('refresh_slow', { upstream: name, waited_ms: this.patienceMs });
    }
  }

  /**
   * Checks of one upstream never overlap, or the answer of an older one could replace a newer
   * one. A request that arrives during a check (a snapshot was just published) is not dropped:
   * one more check follows, for everybody who asked meanwhile.
   */
  private check(cfg: McpProxyToolConfig): Promise<void> {
    const current = this.checks.get(cfg);
    if (current) return (current.next ??= current.running.then(() => this.startCheck(cfg)));
    return this.startCheck(cfg);
  }

  private startCheck(cfg: McpProxyToolConfig): Promise<void> {
    const check: Check = { since: Date.now(), running: Promise.resolve() };
    this.checks.set(cfg, check);
    // With a follow-up the entry stays until that one replaces it, so nothing slips in between.
    check.running = this.refreshUpstream(cfg).finally(() => { if (!check.next) this.checks.delete(cfg); });
    return check.running;
  }

  /** Start the background refresh timer. */
  start(): void {
    this.timer = setInterval(() => {
      // An upstream that is being checked is skipped: the next tick comes soon anyway.
      for (const cfg of this.configs) if (!this.checks.has(cfg)) void this.startCheck(cfg);
    }, this.intervalMs);
  }

  /** Stop the background refresh timer. */
  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /** Never throws: a failure is logged, and the upstream keeps the tools it had. */
  private async refreshUpstream(cfg: McpProxyToolConfig): Promise<void> {
    if (!this.configs.includes(cfg)) return; // removed or edited since the check was asked for
    let ips: string[];
    try {
      ips = await this.resolver.resolve(cfg.service_dns);
    } catch {
      this.logger.warn('refresh_dns_failed', { upstream: cfg.name });
      this.metrics.refreshFailures.inc({ upstream: cfg.name });
      return;
    }

    if (ips.length === 0) {
      this.logger.warn('refresh_no_pods', { upstream: cfg.name });
      this.metrics.refreshFailures.inc({ upstream: cfg.name });
      return;
    }

    // Connect via the headless Service DNS so each refresh re-resolves to a live
    // pod (consistent with the call-path driver). `ips` above is just a liveness gate.
    let driver: UpstreamToolLister | undefined;
    try {
      driver = this.openUpstream(cfg);
      await driver.connect();
      const tools = await driver.listTools();
      if (!this.configs.includes(cfg)) return; // or its old tools would come back
      this.registry.replaceToolsForUpstream(cfg, tools);
      this.metrics.refreshSuccess.inc({ upstream: cfg.name });
      this.logger.info('refresh_ok', { upstream: cfg.name, tool_count: tools.length });
    } catch (err) {
      this.logger.warn('refresh_upstream_failed', { upstream: cfg.name, error: err instanceof Error ? err.message : String(err) });
      this.metrics.refreshFailures.inc({ upstream: cfg.name });
    } finally {
      await driver?.disconnect().catch(() => {});
    }
  }
}
