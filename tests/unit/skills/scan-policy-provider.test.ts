import { describe, expect, it, vi } from 'vitest';
import type { RuntimeSettingRow, RuntimeSettingsRepository } from '../../../src/contracts/outbound/runtime-settings.js';
import {
  EMPTY_POLICY,
  SCAN_POLICY_KEY,
  createScanPolicyProvider,
  createScanPolicyStore,
} from '../../../src/services/skills/scan-policy/index.js';

function memoryRepo(initial?: string): RuntimeSettingsRepository & { rows: Map<string, RuntimeSettingRow>; fail: boolean } {
  const rows = new Map<string, RuntimeSettingRow>();
  if (initial !== undefined) rows.set(SCAN_POLICY_KEY, { key: SCAN_POLICY_KEY, value: initial, updatedAt: 1, updatedBy: 't' });
  const repo = {
    rows,
    fail: false,
    async get(key: string) {
      if (repo.fail) throw new Error('db down');
      return rows.get(key) ?? null;
    },
    async set(key: string, value: string, updatedBy: string, now: number) {
      if (repo.fail) throw new Error('db down');
      rows.set(key, { key, value, updatedAt: now, updatedBy });
    },
    async delete(key: string) { rows.delete(key); },
  };
  return repo;
}

const customPolicy = JSON.stringify({
  ...EMPTY_POLICY,
  custom: [{ id: 'custom-hello', description: 'hello', pattern: 'hello', flags: 'i', severity: 'high', enabled: true }],
});

describe('scan policy provider', () => {
  it('returns the empty policy when nothing is stored', async () => {
    const provider = createScanPolicyProvider({ repo: memoryRepo() });
    expect(await provider.current()).toEqual(EMPTY_POLICY);
  });

  it('reads the stored policy', async () => {
    const provider = createScanPolicyProvider({ repo: memoryRepo(customPolicy) });
    expect((await provider.current()).custom.map(rule => rule.id)).toEqual(['custom-hello']);
  });

  it('falls back to the empty policy on corrupt storage', async () => {
    const provider = createScanPolicyProvider({ repo: memoryRepo('{not json') });
    expect(await provider.current()).toEqual(EMPTY_POLICY);
  });

  it('keeps the last good policy when the store fails (an outage never means zero rules)', async () => {
    const repo = memoryRepo(customPolicy);
    const warn = vi.fn();
    const provider = createScanPolicyProvider({ repo, onError: warn, ttlMs: 0 });
    await provider.current();
    repo.fail = true;
    expect((await provider.current()).custom).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('on an outage keeps the last good custom rules but drops exemptions, judge and built-in overrides', async () => {
    const full = JSON.stringify({
      ...EMPTY_POLICY,
      builtins: { 'remote-shell': { enabled: false } },
      exemptions: [{ path: 'team/*', note: 'internal' }],
      custom: [{ id: 'custom-hello', description: 'hello', pattern: 'hello', flags: 'i', severity: 'high', enabled: true }],
    });
    const repo = memoryRepo(full);
    const provider = createScanPolicyProvider({ repo, onError: vi.fn(), ttlMs: 0 });
    await provider.current();
    repo.fail = true;
    expect(await provider.current()).toEqual({ ...EMPTY_POLICY, custom: expect.any(Array) });
    const fallback = await provider.current();
    expect(fallback.custom.map(rule => rule.id)).toEqual(['custom-hello']);
    expect(fallback.builtins).toEqual({});
    expect(fallback.exemptions).toEqual([]);
  });

  it('falls back to the empty policy when the very first read fails', async () => {
    const repo = memoryRepo(customPolicy);
    repo.fail = true;
    const provider = createScanPolicyProvider({ repo });
    expect(await provider.current()).toEqual(EMPTY_POLICY);
  });

  it('invalidate drops the cache so the next read sees a new row', async () => {
    const repo = memoryRepo();
    const provider = createScanPolicyProvider({ repo, ttlMs: 60_000 });
    expect((await provider.current()).custom).toHaveLength(0);
    repo.rows.set(SCAN_POLICY_KEY, { key: SCAN_POLICY_KEY, value: customPolicy, updatedAt: 2, updatedBy: 't' });
    expect((await provider.current()).custom).toHaveLength(0);
    provider.invalidate();
    expect((await provider.current()).custom).toHaveLength(1);
  });
});

describe('scan policy store', () => {
  it('rejects an invalid policy and stores nothing', async () => {
    const repo = memoryRepo();
    const store = createScanPolicyStore({ repo, now: () => 5 });
    const result = await store.save({ ...EMPTY_POLICY, custom: [{ id: 'bad', description: '', pattern: '(', flags: '', severity: 'high', enabled: true }] }, 'op');
    expect(result.ok).toBe(false);
    expect(repo.rows.size).toBe(0);
  });

  it('saves a valid policy with the actor and round-trips it', async () => {
    const repo = memoryRepo();
    const store = createScanPolicyStore({ repo, now: () => 5 });
    const saved = await store.save(JSON.parse(customPolicy), 'alice');
    expect(saved.ok).toBe(true);
    expect(repo.rows.get(SCAN_POLICY_KEY)?.updatedBy).toBe('alice');
    const loaded = await store.load();
    expect(loaded.policy.custom.map(rule => rule.id)).toEqual(['custom-hello']);
    expect(loaded.updatedBy).toBe('alice');
  });
});
