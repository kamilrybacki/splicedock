import { describe, expect, it, vi } from 'vitest';
import { createCacheSync, type CacheSyncDeps } from '../../src/create-cache-sync.js';

// A sibling's saved scan policy must reach this replica before the rescan it triggers.
describe('createCacheSync scan-policy invalidation', () => {
  it('drops the cached scan policy before the skill catalog is re-scanned', async () => {
    const order: string[] = [];
    const deps = {
      store: { isPostgres: false, notify: vi.fn() },
      dbTarget: 'sqlite',
      config: { server: { cli_whitelist: [] } },
      skills: { refresh: vi.fn(async () => { order.push('refresh'); }) },
      invalidateScanPolicy: () => { order.push('invalidate'); },
    } as unknown as CacheSyncDeps;
    const { cacheSync, invalidationBus } = await createCacheSync(deps);
    await cacheSync.applyMessage({ kind: 'skills', origin: 'other' });
    expect(order).toEqual(['invalidate', 'refresh']);
    await invalidationBus.stop();
  });
});

describe('createCacheSync MCP policy invalidation', () => {
  it('reloads policy on a sibling notification and reconciles missed changes', async () => {
    const reload = vi.fn(async () => undefined);
    let revision = 'one';
    const deps = {
      store: { isPostgres: false, notify: vi.fn(), runtimeFingerprint: async () => ({
        tools: 'tools', profiles: 'profiles', policy: 'policy', 'mcp-guard': revision,
      }) },
      dbTarget: 'sqlite',
      config: { server: { cli_whitelist: [] } },
      reloadMcpGuard: reload,
    } as unknown as CacheSyncDeps;
    const { cacheSync } = await createCacheSync(deps);
    await cacheSync.prime();
    revision = 'two';
    await cacheSync.applyMessage({ kind: 'mcp-guard', origin: 'other' });
    await cacheSync.reconcile();
    expect(reload).toHaveBeenCalledTimes(1);
    revision = 'three';
    await cacheSync.reconcile();
    expect(reload).toHaveBeenCalledTimes(2);
    cacheSync.stop();
  });
});
