import { describe, expect, it, vi } from 'vitest';
import { createScanPolicyPort } from '../../src/scan-policy-port.js';
import type { LoadedScanPolicy, ScanPolicyStore } from '../../src/services/skills/scan-policy/provider.js';
import { EMPTY_POLICY } from '../../src/services/skills/scan-policy/index.js';

const sharedBy = ['skills', 'mcp', 'code-mode'];

const loaded = (over: Partial<LoadedScanPolicy> = {}): LoadedScanPolicy => ({ policy: EMPTY_POLICY, updatedAt: null, updatedBy: null, ...over });

function make(over: { store?: Partial<ScanPolicyStore>; env?: Record<string, string>; judge?: unknown; exempt?: string[] } = {}) {
  const store: ScanPolicyStore = { load: async () => loaded(), save: async () => ({ ok: true, policy: EMPTY_POLICY }), reset: async () => undefined, ...over.store };
  const invalidate = vi.fn();
  const publish = vi.fn(async () => undefined);
  const port = createScanPolicyPort({
    store, provider: { invalidate }, publish, env: over.env ?? {},
    judge: async () => over.judge as never, exemptedPaths: () => over.exempt ?? [],
  });
  return { port, invalidate, publish };
}

describe('scan policy port', () => {
  it('composes the policy with the catalog, fixed checks and exempt paths', async () => {
    const { port } = make({ store: { load: async () => loaded({ updatedAt: 5, updatedBy: 'me' }) }, exempt: ['a/b'] });
    const v = await port.get();
    expect(v.builtins.map((b) => b.id)).toContain('prompt-injection');
    expect(v.fixedChecks.length).toBeGreaterThan(0);
    expect(v.exemptedPaths).toEqual(['a/b']);
    expect(v).toMatchObject({ updatedAt: 5, updatedBy: 'me', judge: { configured: false, source: 'none' } });
  });
  it('reports the judge source and shared planes without exposing any key', async () => {
    const panel = await make({ judge: { baseUrl: 'https://x', model: 'm', apiKey: 'zz-secret' } }).port.get();
    expect(panel.judge).toEqual({ configured: true, source: 'panel', sharedBy });
    const env = await make({ judge: { baseUrl: 'https://x', model: 'm' }, env: { SPLICEDOCK_SKILLS_JUDGE_MODEL: 'm', SPLICEDOCK_SKILLS_JUDGE_BASE_URL: 'https://x' } }).port.get();
    expect(env.judge.source).toBe('env');
    expect(JSON.stringify(panel)).not.toContain('zz-secret');
  });
  it('a failing judge resolver does not break the view', async () => {
    const port = createScanPolicyPort({ store: { load: async () => loaded(), save: vi.fn(), reset: vi.fn() }, provider: { invalidate() {} }, publish: async () => undefined, env: {}, judge: async () => { throw new Error('x'); }, exemptedPaths: () => [] });
    expect((await port.get()).judge).toEqual({ configured: false, source: 'none', sharedBy });
  });
  it('save: invalidates and publishes only when accepted', async () => {
    const ok = make();
    expect(await ok.port.save({}, 'me')).toEqual({ ok: true });
    expect(ok.invalidate).toHaveBeenCalledTimes(1);
    expect(ok.publish).toHaveBeenCalledWith('skills');
    const bad = make({ store: { save: async () => ({ ok: false, errors: ['nope'] }) } });
    expect(await bad.port.save({}, 'me')).toEqual({ ok: false, errors: ['nope'] });
    expect(bad.invalidate).not.toHaveBeenCalled();
    expect(bad.publish).not.toHaveBeenCalled();
  });
  it('save: a failing publish does not fail a stored policy', async () => {
    const { port } = make();
    const p = createScanPolicyPort({ store: { load: async () => loaded(), save: async () => ({ ok: true, policy: EMPTY_POLICY }), reset: async () => undefined }, provider: { invalidate() {} }, publish: async () => { throw new Error('bus'); }, env: {}, judge: async () => undefined, exemptedPaths: () => [] });
    expect(await p.save({}, 'me')).toEqual({ ok: true });
    expect(port).toBeDefined();
  });
  it('reset clears the store, invalidates and publishes', async () => {
    const reset = vi.fn(async () => undefined);
    const { port, invalidate, publish } = make({ store: { reset } });
    await port.reset('me');
    expect(reset).toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalled();
    expect(publish).toHaveBeenCalledWith('skills');
  });
});
