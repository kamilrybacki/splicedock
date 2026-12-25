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

/** The newest check of an upstream, and the one that was asked for meanwhile. */
interface Check {
  readonly since: number;
  running: Promise<void>;
  next?: Promise<void>;
}

/** True when `work` ended within `ms`. */
async function endsWithin(ms: number, work: Promise<unknown>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const over = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), ms); });
  return await Promise.race([work.then(() => true), over]).finally(() => clearTimeout(timer));
}

export class ToolRefreshService {
  private timer?: ReturnType<typeof setInterval>;
  private readonly checks = new Map<McpProxyToolConfig, Check>();
  /** Number of the newest check whose tools were registered. */
  private readonly registered = new WeakMap<McpProxyToolConfig, number>();
  private started = 0;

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

  /** Check every upstream, all at the same time. A server that keeps an earlier check waiting is not waited for. */
  async probeOnce(): Promise<void> {
    await this.refresh(this.configs, (cfg) => !this.isLate(this.checks.get(cfg)));
  }

  /** Discover one upstream now: it was added or edited, or a call needs it to be assessed again. */
  async refreshOne(cfg: McpProxyToolConfig): Promise<void> {
    await this.refresh([cfg], () => true);
  }

  /** Resolves when the upstreams have been checked, at the latest after `patienceMs`. */
  private async refresh(configs: readonly McpProxyToolConfig[], waitFor: (cfg: McpProxyToolConfig) => boolean): Promise<void> {
    const work = configs.map((cfg) => {
      const wait = waitFor(cfg);
      const check = this.check(cfg);
      return wait ? check : undefined;
    });
    if (await endsWithin(this.patienceMs, Promise.all(work))) return;
    for (const { name } of configs.filter((cfg) => this.checks.has(cfg))) {
      this.logger.warn('refresh_slow', { upstream: name, waited_ms: this.patienceMs });
    }
  }

  /**
   * A request that arrives during a check (a snapshot was just published) is not dropped: one
   * more check follows, for everybody who asked meanwhile. It does not wait for one that is
   * late, which may hang on a dead connection for a minute.
   */
  private check(cfg: McpProxyToolConfig): Promise<void> {
    const current = this.checks.get(cfg);
    if (current?.next) return current.next;
    if (!current || this.isLate(current)) return this.startCheck(cfg);
    current.next = endsWithin(current.since + this.lateMs - Date.now(), current.running).then(() => this.startCheck(cfg));
    return current.next;
  }

  /** Half of the time that a caller waits, so that a call can still get its answer from the next check. */
  private get lateMs(): number { return this.patienceMs / 2; }
  private isLate(check: Check | undefined): boolean {
    return check !== undefined && Date.now() - check.since >= this.lateMs;
  }

  private startCheck(cfg: McpProxyToolConfig): Promise<void> {
    const check: Check = { since: Date.now(), running: Promise.resolve() };
    this.checks.set(cfg, check);
    check.running = this.refreshUpstream(cfg, ++this.started).finally(() => {
      // With a follow-up the entry stays until that one replaces it, so nothing slips in between.
      if (!check.next && this.checks.get(cfg) === check) this.checks.delete(cfg);
    });
    return check.running;
  }

  /** Start the background refresh timer. */
  start(): void {
    this.timer = setInterval(() => {
      for (const cfg of this.configs) {
        const current = this.checks.get(cfg);
        // An upstream that is being checked is skipped: the next tick comes soon anyway.
        if (!current || (this.isLate(current) && !current.next)) void this.startCheck(cfg);
      }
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
  private async refreshUpstream(cfg: McpProxyToolConfig, number: number): Promise<void> {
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
      if (number < (this.registered.get(cfg) ?? 0)) return; // a check that started later was faster
      this.registered.set(cfg, number);
      const taken = this.registry.replaceToolsForUpstream(cfg, tools, this.configs.map(({ name }) => name));
      if (taken.length > 0) this.logger.warn('refresh_names_taken', { upstream: cfg.name, tools: taken });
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
