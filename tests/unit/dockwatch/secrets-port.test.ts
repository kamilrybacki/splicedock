import { describe, expect, it, vi } from 'vitest';
import { createFeatureSecretsPort } from '../../../src/dockwatch-secrets-port.js';
import type { SecretStatus, SecretStore } from '../../../src/services/runtime-settings/secrets.js';

const SECRET = 'port-test-secret-value';
const status = (o: Partial<SecretStatus> = {}): SecretStatus => ({ state: 'missing', envSet: false, uiStored: 'none', updatedAt: null, updatedBy: null, ...o });

function fake(over: Partial<SecretStore> = {}): SecretStore {
  return {
    getKey: async () => undefined,
    hasKey: async () => false,
    status: async () => status(),
    set: async () => ({ ok: true }),
    clear: async () => undefined,
    ...over,
  };
}
const mk = (store: SecretStore, o: { onChange?: () => Promise<unknown>; onKeyChanged?: () => void; available?: boolean; envName?: string } = {}) =>
  createFeatureSecretsPort({
    urlhaus: { store, envName: o.envName ?? 'URLHAUS_AUTH_KEY', available: o.available ?? true },
    onChange: o.onChange ?? (async () => undefined),
    ...(o.onKeyChanged ? { onKeyChanged: o.onKeyChanged } : {}),
    warn: () => undefined,
  });

describe('feature secrets port', () => {
  it('lists the urlhaus field with the store status and env name', async () => {
    const port = mk(fake({ status: async () => status({ state: 'ui', uiStored: 'set', updatedAt: 5, updatedBy: 'alice' }) }));
    const [f] = await port.list();
    expect(f).toMatchObject({ id: 'urlhaus', envName: 'URLHAUS_AUTH_KEY', state: 'ui', uiStored: 'set', available: true, updatedAt: 5, updatedBy: 'alice' });
    expect(f?.description).toContain('urlhaus:hosts');
  });

  it('reports unavailable when no admin token can seed the key', async () => {
    const [f] = await mk(fake(), { available: false }).list();
    expect(f?.available).toBe(false);
  });

  it('is empty when no urlhaus feed is configured', async () => {
    const port = createFeatureSecretsPort({ urlhaus: undefined, onChange: async () => undefined, warn: () => undefined });
    expect(await port.list()).toEqual([]);
    expect(await port.set('urlhaus', SECRET, 'a')).toEqual({ ok: false, reason: 'unknown' });
    expect(await port.clear('urlhaus', 'a')).toEqual({ ok: false, reason: 'unknown' });
  });

  it('rejects unknown ids', async () => {
    const port = mk(fake());
    expect(await port.set('nope', SECRET, 'a')).toEqual({ ok: false, reason: 'unknown' });
    expect(await port.clear('nope', 'a')).toEqual({ ok: false, reason: 'unknown' });
  });

  it('set stores with the actor and re-evaluates admissions', async () => {
    const set = vi.fn(async () => ({ ok: true as const }));
    const onChange = vi.fn(async () => undefined);
    expect(await mk(fake({ set }), { onChange }).set('urlhaus', SECRET, 'alice')).toEqual({ ok: true });
    expect(set).toHaveBeenCalledWith(SECRET, 'alice');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('passes a refusal through without re-evaluating', async () => {
    const onChange = vi.fn(async () => undefined);
    const port = mk(fake({ set: async () => ({ ok: false, reason: 'invalid' }) }), { onChange });
    expect(await port.set('urlhaus', 'bad value', 'a')).toEqual({ ok: false, reason: 'invalid' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('clear deletes and re-evaluates', async () => {
    const clear = vi.fn(async () => undefined);
    const onChange = vi.fn(async () => undefined);
    expect(await mk(fake({ clear }), { onChange }).clear('urlhaus', 'alice')).toEqual({ ok: true });
    expect(clear).toHaveBeenCalledWith('alice');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('a failing re-evaluation does not fail the write and logs no value', async () => {
    const warn = vi.fn();
    const port = createFeatureSecretsPort({
      urlhaus: { store: fake(), envName: 'E', available: true },
      onChange: async () => { throw new Error(`boom ${SECRET}`); },
      warn,
    });
    expect(await port.set('urlhaus', SECRET, 'a')).toEqual({ ok: true });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SECRET);
    expect(warn).toHaveBeenCalled();
  });

  it('kicks an immediate feed run after a successful set and clear, not after a refused set; a failing re-probe still kicks', async () => {
    const onKeyChanged = vi.fn();
    const store = fake({ set: vi.fn(async (v: string) => (v === 'bad' ? { ok: false, reason: 'invalid' } as const : { ok: true } as const)) });
    const port = mk(store, { onKeyChanged, onChange: async () => { throw new Error('probe down'); } });
    expect(await port.set('urlhaus', 'bad', 'a')).toEqual({ ok: false, reason: 'invalid' });
    expect(onKeyChanged).not.toHaveBeenCalled();
    await port.set('urlhaus', 'good-key-1', 'a');
    expect(onKeyChanged).toHaveBeenCalledTimes(1);
    await port.clear('urlhaus', 'a');
    expect(onKeyChanged).toHaveBeenCalledTimes(2);
  });
  it('a throwing kick never fails the save', async () => {
    const port = mk(fake({ set: async () => ({ ok: true }) }), { onKeyChanged: () => { throw new Error('x'); } });
    expect(await port.set('urlhaus', 'good-key-1', 'a')).toEqual({ ok: true });
  });

  describe('skills judge field', () => {
    const mkJ = (store: SecretStore, onChange: () => Promise<unknown> = async () => undefined, urlhaus?: SecretStore) =>
      createFeatureSecretsPort({
        urlhaus: urlhaus ? { store: urlhaus, envName: 'U', available: true } : undefined,
        skillsJudge: { store, envName: 'SPLICEDOCK_SKILLS_JUDGE_API_KEY', available: true, onChange },
        onChange: async () => { throw new Error('urlhaus probe must not run for the judge key'); },
        warn: () => undefined,
      });

    it('lists alongside urlhaus and never exposes a value', async () => {
      const port = mkJ(fake({ status: async () => status({ state: 'ui', uiStored: 'set' }), getKey: async () => SECRET }), undefined, fake());
      const fields = await port.list();
      expect(fields.map((f) => f.id)).toEqual(['urlhaus', 'skills-judge']);
      expect(fields[1]).toMatchObject({ envName: 'SPLICEDOCK_SKILLS_JUDGE_API_KEY', state: 'ui', available: true });
      expect(JSON.stringify(fields)).not.toContain(SECRET);
    });

    it('set and clear go to the judge store and run only the judge hook', async () => {
      const set = vi.fn(async () => ({ ok: true as const }));
      const clear = vi.fn(async () => undefined);
      const onChange = vi.fn(async () => undefined);
      const port = mkJ(fake({ set, clear }), onChange);
      expect(await port.set('skills-judge', SECRET, 'alice')).toEqual({ ok: true });
      expect(set).toHaveBeenCalledWith(SECRET, 'alice');
      expect(await port.clear('skills-judge', 'alice')).toEqual({ ok: true });
      expect(clear).toHaveBeenCalledWith('alice');
      expect(onChange).toHaveBeenCalledTimes(2);
    });

    it('a refused set does not fire the hook, a throwing hook does not fail the write', async () => {
      const onChange = vi.fn(async () => { throw new Error(`boom ${SECRET}`); });
      const refused = mkJ(fake({ set: async () => ({ ok: false, reason: 'invalid' }) }), onChange);
      expect(await refused.set('skills-judge', 'x', 'a')).toEqual({ ok: false, reason: 'invalid' });
      expect(onChange).not.toHaveBeenCalled();
      expect(await mkJ(fake(), onChange).set('skills-judge', SECRET, 'a')).toEqual({ ok: true });
    });

    it('is absent from the list when not wired', async () => {
      const port = createFeatureSecretsPort({ urlhaus: undefined, onChange: async () => undefined, warn: () => undefined });
      expect(await port.list()).toEqual([]);
      expect(await port.set('skills-judge', SECRET, 'a')).toEqual({ ok: false, reason: 'unknown' });
    });
  });
});
