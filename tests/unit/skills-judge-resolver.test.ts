import { describe, expect, it } from 'vitest';
import { createSkillsJudgeResolver } from '../../src/skills-judge-resolver.js';
import { EMPTY_POLICY, type ScanPolicy } from '../../src/services/skills/scan-policy/index.js';

const policyWith = (judge: Partial<ScanPolicy['judge']>): ScanPolicy => ({ ...EMPTY_POLICY, judge: { ...EMPTY_POLICY.judge, ...judge } });
const mk = (env: Record<string, string>, policy: ScanPolicy, key: string | undefined) =>
  createSkillsJudgeResolver({ env, policy: { current: async () => policy }, key: { getKey: async () => key } });

describe('createSkillsJudgeResolver', () => {
  it('prefers the environment when model and base url are both set', async () => {
    const r = mk({ SPLICEDOCK_SKILLS_JUDGE_MODEL: 'm-env', SPLICEDOCK_SKILLS_JUDGE_BASE_URL: 'https://env.example/v1', SPLICEDOCK_SKILLS_JUDGE_API_KEY: 'envkey-123456' },
      policyWith({ baseUrl: 'https://panel.example/v1', model: 'm-panel' }), 'panelkey-123456');
    expect(await r()).toMatchObject({ model: 'm-env', baseUrl: 'https://env.example/v1', apiKey: 'envkey-123456' });
  });

  it('falls back to the panel settings and the stored key', async () => {
    const r = mk({}, policyWith({ baseUrl: 'https://panel.example/v1', model: 'm-panel', timeoutMs: 5000, maxChars: 4000 }), 'panelkey-123456');
    expect(await r()).toEqual({ baseUrl: 'https://panel.example/v1', model: 'm-panel', apiKey: 'panelkey-123456', timeoutMs: 5000, maxChars: 4000 });
  });

  it('uses defaults for timeout and size and allows a keyless local judge', async () => {
    const r = mk({}, policyWith({ baseUrl: 'http://localhost:11434/v1', model: 'local' }), undefined);
    expect(await r()).toEqual({ baseUrl: 'http://localhost:11434/v1', model: 'local', apiKey: undefined, timeoutMs: 15000, maxChars: 16000 });
  });

  it('is unconfigured (undefined) when nothing is set', async () => {
    expect(await mk({}, EMPTY_POLICY, undefined)()).toBeUndefined();
    expect(await mk({}, policyWith({ model: 'only-model' }), 'k')()).toBeUndefined();
  });

  it('refuses a panel base url that is not https or localhost', async () => {
    expect(await mk({}, policyWith({ baseUrl: 'http://evil.example/v1', model: 'm' }), 'panelkey-123456')()).toBeUndefined();
  });

  it('rejects a query or fragment and strips trailing slashes', async () => {
    expect(await mk({}, policyWith({ baseUrl: 'https://p.example/v1?x=1', model: 'm' }), 'k')()).toBeUndefined();
    expect(await mk({}, policyWith({ baseUrl: 'https://p.example/v1//', model: 'm' }), undefined)()).toMatchObject({ baseUrl: 'https://p.example/v1' });
  });

  it('does not throw on a broken environment; falls back to the panel', async () => {
    const r = mk({ SPLICEDOCK_SKILLS_JUDGE_MODEL: 'm', SPLICEDOCK_SKILLS_JUDGE_BASE_URL: 'not a url' }, policyWith({ baseUrl: 'https://panel.example/v1', model: 'p' }), 'panelkey-123456');
    expect(await r()).toMatchObject({ model: 'p' });
  });
});
