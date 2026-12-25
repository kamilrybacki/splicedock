import { describe, expect, it, vi } from 'vitest';
import { createCodeModeJudgeResolver } from '../../src/code-mode-judge-resolver.js';
import { createSkillsJudgeResolver } from '../../src/skills-judge-resolver.js';
import { createCodeModePolicyProvider, createCodeModePolicyStore } from '../../src/services/code-mode/judge-policy.js';
import { createScriptJudge } from '../../src/services/code-mode/judge.js';
import { EMPTY_POLICY } from '../../src/services/skills/scan-policy/types.js';
import type { RuntimeSettingRow, RuntimeSettingsRepository } from '../../src/contracts/outbound/runtime-settings.js';

const env = {
  SPLICEDOCK_CODE_MODE_JUDGE: 'observe',
  SPLICEDOCK_CODE_MODE_JUDGE_MODEL: 'legacy',
  SPLICEDOCK_CODE_MODE_JUDGE_BASE_URL: 'https://legacy.invalid/v1',
  SPLICEDOCK_CODE_MODE_JUDGE_MAX_SCRIPT_CHARS: '1024',
  SPLICEDOCK_CODE_MODE_JUDGE_PROFILES: 'test-profile',
};

function setup() {
  let row: RuntimeSettingRow | null = null;
  const repo: RuntimeSettingsRepository = {
    get: async () => row,
    set: async (key, value, updatedBy, updatedAt) => { row = { key, value, updatedBy, updatedAt }; },
    delete: async () => { row = null; },
  };
  const warn = vi.fn();
  const provider = createCodeModePolicyProvider(repo, warn);
  const shared = createSkillsJudgeResolver({
    env: {},
    policy: { current: async () => ({ ...EMPTY_POLICY, judge: {
      ...EMPTY_POLICY.judge, baseUrl: 'https://shared.invalid/v1', model: 'shared-default',
    } }) },
    key: { getKey: async () => 'fixture-only-judge-key' },
  });
  const store = createCodeModePolicyStore(repo);
  const resolve = createCodeModeJudgeResolver({ env, policy: provider.current, shared, warn });
  return { repo, store, provider, resolve, shared, warn };
}

describe('Code Mode runtime judge policy', () => {
  it('overrides fields live, preserves env fields, and keeps the shared connection model untouched', async () => {
    const { store, provider, resolve, shared } = setup();
    expect(await resolve()).toMatchObject({ kind: 'active', config: { mode: 'observe', model: 'shared-default', maxScriptChars: 1024 } });
    expect((await store.save({
      mode: 'enforce', model: 'edited', scriptPrompt: 'Extra script context',
      criteria: [{ id: 'bulk', name: 'Bulk operation', prompt: 'Action affects many resources', severity: 'low', enabled: true }],
    }, 'operator')).ok).toBe(true);
    provider.invalidate();
    const current = await resolve();
    expect(current).toMatchObject({ kind: 'active', config: {
      mode: 'enforce', model: 'edited', profiles: ['test-profile'], maxScriptChars: 1024, baseUrl: 'https://shared.invalid/v1',
    } });
    // The Code Mode model must not leak into the shared connection used by skills and MCP.
    expect(await shared()).toMatchObject({ model: 'shared-default' });
    if (current.kind !== 'active') throw new Error('Expected active configuration');
    let system = '';
    const judge = createScriptJudge(current.config, async (_url, init) => {
      system = JSON.parse(String(init?.body)).messages[0].content;
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"verdict":"allow","reason":"fixture-only-judge-key"}' } }] }));
    });
    expect(await judge('return 1;')).toEqual({ verdict: 'allow', reason: '[redacted]' });
    expect(system).toContain('Extra script context');
    expect(system).toContain('Action affects many resources');
    expect(system).toContain('Reply with only JSON');
  });

  it('falls back to env on invalid stored values and fails closed if env has no judge', async () => {
    const { repo, store, provider, resolve, warn } = setup();
    const invalid = { mode: 'unrecognized', baseUrl: 'https://bad.invalid/?example=x' };
    expect((await store.save(invalid, 'operator')).ok).toBe(false);
    await repo.set('code-mode.judge.policy', JSON.stringify(invalid), 'operator', 100);
    provider.invalidate();
    expect(await resolve()).toMatchObject({ kind: 'active', config: { mode: 'observe', model: 'legacy' } });
    expect(warn).toHaveBeenCalled();
    const safe = createCodeModeJudgeResolver({ env: {}, shared: async () => undefined, policy: provider.current, warn });
    expect(await safe()).toEqual({ kind: 'blocked' });
  });

  it('says once which setting cannot be used', async () => {
    const warn = vi.fn();
    const resolve = createCodeModeJudgeResolver({
      env: { SPLICEDOCK_CODE_MODE_JUDGE: 'on' }, shared: async () => undefined, policy: async () => ({ version: 1 }), warn,
    });
    expect([await resolve(), await resolve()]).toEqual([{ kind: 'blocked' }, { kind: 'blocked' }]);
    expect(warn.mock.calls).toEqual([['SPLICEDOCK_CODE_MODE_JUDGE: must be off, observe or enforce']]);
  });

  it('does not downgrade a running enforce gate to env observe when storage becomes unreadable', async () => {
    const { repo, store, provider, resolve } = setup();
    await store.save({ mode: 'enforce' }, 'operator');
    expect(await resolve()).toMatchObject({ kind: 'active', config: { mode: 'enforce' } });
    await repo.set('code-mode.judge.policy', 'corrupted fixture', 'operator', 100);
    provider.invalidate();
    expect(await resolve()).toEqual({ kind: 'blocked' });
  });
});
