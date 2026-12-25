import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLogSink } from '../../src/common/logger.js';
import { toolSchema } from '../../src/config/schema.js';
import type { ToolConfig } from '../../src/config/types.js';
import { createCacheSync, type CacheSyncDeps } from '../../src/create-cache-sync.js';
import { SplicedockStore } from '../../src/services/database/adapters/store.js';
import { yamlManifestCodec } from '../../src/services/profiles/adapters/yaml.js';
import { ProfileRegistry } from '../../src/services/profiles/registry.js';
import { loadRuntimeProfiles } from '../../src/services/profiles/runtime/loader.js';
import { ToolService } from '../../src/services/tools/base.js';
import { ToolRegistry } from '../../src/services/tools/registry.js';
import type { SkillRejection } from '../../src/services/skills/types.js';
import { McpUpstreamManager } from '../../src/services/upstreams/base.js';
import type { McpProxyToolConfig } from '../../src/config/types.js';
import { memoryBroker } from '../helpers/broker.js';
import { mcpProxyTool, splicedockConfig } from '../helpers/config.js';

const httpTool = (name: string): ToolConfig => toolSchema.parse({
  type: 'http', name, namespace: 'myapi', description: 'Get a thing', method: 'GET',
  url: 'https://api.invalid/things/{id}', params: [{ name: 'id', in: 'path', required: true }], auth: { type: 'none' },
});
const cliTool = (name: string, command: string): ToolConfig => toolSchema.parse({
  type: 'cli', name, namespace: 'local', description: 'Run a thing', command,
});
const proxy = (name: string): McpProxyToolConfig => mcpProxyTool({ name, service_dns: `${name}.invalid` });

interface Fixture {
  readonly store: SplicedockStore;
  readonly toolRegistry: ToolRegistry;
  readonly profileRegistry: ProfileRegistry;
  readonly proxyConfigs: McpProxyToolConfig[];
  readonly refreshed: string[];
  readonly credentials: ReturnType<typeof memoryBroker>;
  readonly forgotten: string[];
  deps(extra?: Partial<CacheSyncDeps>): CacheSyncDeps;
}

async function fixture(cliWhitelist?: string[]): Promise<Fixture> {
  const store = await SplicedockStore.open(':memory:');
  const toolRegistry = new ToolRegistry();
  const profileRegistry = new ProfileRegistry();
  const proxyConfigs: McpProxyToolConfig[] = [];
  const refreshed: string[] = [];
  const forgotten: string[] = [];
  const credentials = memoryBroker();
  vi.spyOn(credentials, 'forgetProfile').mockImplementation(async name => { forgotten.push(name); });
  const config = splicedockConfig({ server: { cli_whitelist: cliWhitelist } });
  const upstreams = new McpUpstreamManager(
    proxyConfigs, toolRegistry, { refreshOne: async cfg => { refreshed.push(cfg.name); } }, store, { info() {}, warn() {} },
  );
  return {
    store, toolRegistry, profileRegistry, proxyConfigs, refreshed, credentials, forgotten,
    deps: (extra = {}) => ({
      store, dbTarget: ':memory:', config, toolRegistry, toolService: new ToolService(toolRegistry),
      profileRegistry, upstreams, credentials, ...extra,
    }),
  };
}

interface LogLine { readonly level: string; readonly message: string; readonly [field: string]: unknown }

function parseLine(raw: string): LogLine {
  const value: unknown = JSON.parse(raw);
  if (typeof value !== 'object' || value === null) throw new Error('expected a log object');
  const { level, message, ...rest } = value as Record<string, unknown>;
  return { ...rest, level: String(level), message: String(message) };
}

describe('createCacheSync', () => {
  let fx: Fixture;
  let lines: LogLine[];

  beforeEach(async () => {
    lines = [];
    setLogSink(raw => { lines.push(parseLine(raw)); });
    fx = await fixture();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    setLogSink(() => {});
    await fx.store.close();
  });

  describe('on SQLite (single instance)', () => {
    it('returns a no-op bus and does not record a baseline or listen', async () => {
      const fingerprint = vi.spyOn(fx.store, 'runtimeFingerprint');
      const { invalidationBus, cacheSync } = await createCacheSync(fx.deps());
      expect(invalidationBus.replicaId).toBe('single-instance');
      expect(fingerprint).not.toHaveBeenCalled();
      expect(lines.filter(l => l.message.startsWith('invalidation listener'))).toEqual([]);
      cacheSync.stop();
    });

    it('never publishes through the store, since there are no siblings to tell', async () => {
      const notify = vi.spyOn(fx.store, 'notify');
      const { invalidationBus } = await createCacheSync(fx.deps());
      await invalidationBus.publish('tools');
      expect(notify).not.toHaveBeenCalled();
    });

    it('has no baseline, so the first reconcile reloads every kind it tracks', async () => {
      const reloadMcpGuard = vi.fn(async () => undefined);
      const { cacheSync } = await createCacheSync(fx.deps({ reloadMcpGuard }));
      await fx.store.upsertRuntimeTool('myapi__get_thing', 'http', httpTool('get_thing'));
      await cacheSync.reconcile();
      expect(fx.toolRegistry.getTool('myapi__get_thing')?.source).toBe('runtime');
      expect(reloadMcpGuard).toHaveBeenCalledTimes(1);
      const drift = lines.find(l => l.message === 'cache reconcile: drift detected, reloading');
      expect(drift?.['kinds']).toEqual(['tools', 'profiles', 'policy', 'mcp-guard']);
      cacheSync.stop();
    });
  });

  describe('when the store is Postgres', () => {
    // The Postgres branch is driven over a real SQLite store whose isPostgres flag is forced on.
    // The DSN points at a closed loopback port, so the listener fails to connect at once and the
    // bus falls back to its reconnect timer; nothing leaves the machine.
    const DSN = 'postgres://postgres@127.0.0.1:1/none';

    async function postgres(extra: Partial<CacheSyncDeps> = {}) {
      vi.spyOn(fx.store, 'isPostgres', 'get').mockReturnValue(true);
      return createCacheSync(fx.deps({ dbTarget: DSN, ...extra }));
    }

    it('records the database digests before the listener starts', async () => {
      const fingerprint = vi.spyOn(fx.store, 'runtimeFingerprint');
      const { invalidationBus, cacheSync } = await postgres();
      expect(fingerprint).toHaveBeenCalledTimes(1);
      expect(invalidationBus.replicaId).not.toBe('single-instance');
      cacheSync.stop();
      await invalidationBus.stop();
    });

    it('starts the listener, and a failed connect is logged rather than thrown', async () => {
      const { invalidationBus, cacheSync } = await postgres();
      expect(lines.some(l => l.level === 'warn' && l.message === 'invalidation listener connect failed')).toBe(true);
      cacheSync.stop();
      await invalidationBus.stop();
    });

    it('has a baseline, so a reconcile with nothing changed reloads nothing', async () => {
      const reloadMcpGuard = vi.fn(async () => undefined);
      const { invalidationBus, cacheSync } = await postgres({ reloadMcpGuard });
      await cacheSync.reconcile();
      expect(reloadMcpGuard).not.toHaveBeenCalled();
      expect(lines.some(l => l.message === 'cache reconcile: drift detected, reloading')).toBe(false);
      cacheSync.stop();
      await invalidationBus.stop();
    });

    it('notices a change committed after the baseline was recorded', async () => {
      const { invalidationBus, cacheSync } = await postgres();
      await fx.store.upsertRuntimeTool('myapi__get_thing', 'http', httpTool('get_thing'));
      await cacheSync.reconcile();
      expect(fx.toolRegistry.getTool('myapi__get_thing')).toBeDefined();
      const drift = lines.find(l => l.message === 'cache reconcile: drift detected, reloading');
      expect(drift?.['kinds']).toEqual(['tools']);
      cacheSync.stop();
      await invalidationBus.stop();
    });

    it('publishes through the store on the shared invalidation channel', async () => {
      const notify = vi.spyOn(fx.store, 'notify').mockResolvedValue(undefined);
      const { invalidationBus, cacheSync } = await postgres();
      await invalidationBus.publish('profiles', 'ops');
      expect(notify).toHaveBeenCalledTimes(1);
      const [channel, payload] = notify.mock.calls[0] ?? [];
      expect(channel).toBe('splicedock_invalidate');
      expect(JSON.parse(String(payload))).toEqual({ kind: 'profiles', key: 'ops', origin: invalidationBus.replicaId });
      cacheSync.stop();
      await invalidationBus.stop();
    });
  });

  describe('reloading runtime tools', () => {
    it('re-reads the runtime tool set and reconciles MCP upstreams from the store', async () => {
      const { cacheSync } = await createCacheSync(fx.deps());
      await fx.store.upsertRuntimeTool('myapi__get_thing', 'http', httpTool('get_thing'));
      await fx.store.upsertRuntimeTool('up', 'mcp_proxy', proxy('up'));
      await cacheSync.applyMessage({ kind: 'tools', origin: 'sibling' });
      expect(fx.toolRegistry.getTool('myapi__get_thing')?.source).toBe('runtime');
      expect(fx.proxyConfigs.map(c => c.name)).toEqual(['up']);
      expect(fx.refreshed).toEqual(['up']);

      await fx.store.deleteRuntimeTool('myapi__get_thing');
      await fx.store.deleteRuntimeTool('up', 'mcp_proxy');
      await cacheSync.applyMessage({ kind: 'tools', origin: 'sibling' });
      expect(fx.toolRegistry.getTool('myapi__get_thing')).toBeUndefined();
      expect(fx.proxyConfigs).toEqual([]);
    });

    it('applies the configured cli whitelist to runtime cli tools', async () => {
      fx = await fixture(['echo']);
      const { cacheSync } = await createCacheSync(fx.deps());
      await fx.store.upsertRuntimeTool('local__ok', 'cli', cliTool('ok', 'echo'));
      await fx.store.upsertRuntimeTool('local__banned', 'cli', cliTool('banned', 'rm'));
      await cacheSync.applyMessage({ kind: 'tools', origin: 'sibling' });
      expect(fx.toolRegistry.getTool('local__ok')).toBeDefined();
      expect(fx.toolRegistry.getTool('local__banned')).toBeUndefined();
      expect(lines.some(l => l.message === 'runtime cli tool command no longer whitelisted — skipping')).toBe(true);
    });

    it('reports a failing reload as a warning and keeps serving', async () => {
      const { cacheSync } = await createCacheSync(fx.deps());
      vi.spyOn(fx.store, 'listRuntimeTools').mockRejectedValue(new Error('db gone'));
      await expect(cacheSync.applyMessage({ kind: 'tools', origin: 'sibling' })).resolves.toBeUndefined();
      expect(lines.some(l => l.level === 'warn' && l.message === 'cache reload failed' && l['kind'] === 'tools')).toBe(true);
      cacheSync.stop();
    });
  });

  describe('reloading profiles', () => {
    it('applies a sibling change and forgets the credentials of a deleted profile', async () => {
      await fx.store.upsertRuntimeProfile('ops', ['grafana__*']);
      await fx.store.upsertRuntimeProfile('dev', ['gh__*']);
      await loadRuntimeProfiles(fx.store, fx.profileRegistry, { info() {}, warn() {} }, yamlManifestCodec);
      const { cacheSync } = await createCacheSync(fx.deps());

      await fx.store.deleteRuntimeProfile('dev');
      await cacheSync.applyMessage({ kind: 'profiles', key: 'dev', origin: 'sibling' });

      expect(fx.profileRegistry.getProfile('dev')).toBeUndefined();
      expect(fx.profileRegistry.getProfile('ops')).toMatchObject({ tools: ['grafana__*'] });
      expect(fx.forgotten).toEqual(['dev']);
    });

    it('does not forget a profile that was only edited', async () => {
      await fx.store.upsertRuntimeProfile('ops', ['grafana__*']);
      await loadRuntimeProfiles(fx.store, fx.profileRegistry, { info() {}, warn() {} }, yamlManifestCodec);
      const { cacheSync } = await createCacheSync(fx.deps());
      await fx.store.upsertRuntimeProfile('ops', ['grafana__*', 'argocd__*']);
      await cacheSync.applyMessage({ kind: 'profiles', key: 'ops', origin: 'sibling' });
      expect(fx.profileRegistry.getProfile('ops')).toMatchObject({ tools: ['grafana__*', 'argocd__*'] });
      expect(fx.forgotten).toEqual([]);
    });

    it('forgets a profile that was deleted and recreated under the same name', async () => {
      await fx.store.upsertRuntimeProfile('ops', ['grafana__*']);
      await loadRuntimeProfiles(fx.store, fx.profileRegistry, { info() {}, warn() {} }, yamlManifestCodec);
      const { cacheSync } = await createCacheSync(fx.deps());
      // created_at is a persisted second-resolution stamp: make the recreate land later.
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(Date.now() + 10_000);
        await fx.store.deleteRuntimeProfile('ops');
        await fx.store.upsertRuntimeProfile('ops', ['gh__*']);
        await cacheSync.applyMessage({ kind: 'profiles', origin: 'sibling' });
      } finally {
        vi.useRealTimers();
      }
      expect(fx.profileRegistry.getProfile('ops')).toMatchObject({ tools: ['gh__*'] });
      expect(fx.forgotten).toEqual(['ops']);
    });
  });

  describe('reloading skills', () => {
    it('has nothing to re-scan when skills are disabled', async () => {
      const { cacheSync } = await createCacheSync(fx.deps({ invalidateScanPolicy: vi.fn() }));
      await expect(cacheSync.applyMessage({ kind: 'skills', origin: 'sibling' })).resolves.toBeUndefined();
      expect(lines.some(l => l.message === 'cache reload failed')).toBe(false);
    });

    it('re-scans without a scan-policy hook when none is wired', async () => {
      const refresh = vi.fn(async (): Promise<readonly SkillRejection[]> => []);
      const { cacheSync } = await createCacheSync(fx.deps({ skills: { refresh } }));
      await cacheSync.applyMessage({ kind: 'skills', origin: 'sibling' });
      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('logs a failing re-scan instead of throwing', async () => {
      const refresh = vi.fn(async (): Promise<readonly SkillRejection[]> => { throw new Error('disk gone'); });
      const { cacheSync } = await createCacheSync(fx.deps({ skills: { refresh } }));
      await expect(cacheSync.applyMessage({ kind: 'skills', origin: 'sibling' })).resolves.toBeUndefined();
      expect(lines.some(l => l.level === 'warn' && l.message === 'cache reload failed' && l['kind'] === 'skills')).toBe(true);
    });
  });

  describe('reloading the MCP guard policy', () => {
    it('is a no-op when no reload hook is wired', async () => {
      const { cacheSync } = await createCacheSync(fx.deps());
      await expect(cacheSync.applyMessage({ kind: 'mcp-guard', origin: 'sibling' })).resolves.toBeUndefined();
      expect(lines.some(l => l.message === 'cache reload failed')).toBe(false);
      cacheSync.stop();
    });

    it('calls the wired hook on a sibling message', async () => {
      const reloadMcpGuard = vi.fn(async () => undefined);
      const { cacheSync } = await createCacheSync(fx.deps({ reloadMcpGuard }));
      await cacheSync.applyMessage({ kind: 'mcp-guard', origin: 'sibling' });
      expect(reloadMcpGuard).toHaveBeenCalledTimes(1);
      cacheSync.stop();
    });
  });
});
