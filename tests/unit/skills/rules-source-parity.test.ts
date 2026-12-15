import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES, scanSkill } from '../../../src/services/skills/scan/index.js';
import { EMPTY_POLICY, effectiveRules, type ScanPolicy } from '../../../src/services/skills/scan-policy/index.js';
import { rulesSourceFrom, type ScanPolicyProvider } from '../../../src/services/skills/scan-policy/provider.js';

const POLICY: ScanPolicy = {
  ...EMPTY_POLICY,
  custom: [{ id: 'custom-forbidden-word', description: 'forbidden', pattern: 'FORBIDDEN-WORD', flags: 'i', severity: 'high', enabled: true }],
};
const provider = (current: () => Promise<ScanPolicy>): ScanPolicyProvider => ({ current, invalidate: () => undefined });
const bytes = (text: string) => [{ path: 'SKILL.md', bytes: new TextEncoder().encode(text) }] as never;

describe('rulesSourceFrom (shared by upload, learn and the registry refresh)', () => {
  it('yields exactly effectiveRules(policy), so every ingress gives the same findings', async () => {
    const rules = await rulesSourceFrom(provider(async () => POLICY))();
    expect(rules).toEqual(effectiveRules(POLICY));
    const files = bytes('---\nname: x\ndescription: y\n---\nthis has a forbidden-word inside');
    const viaSource = scanSkill(files, rules, {});
    const viaRegistry = scanSkill(files, effectiveRules(POLICY), {});
    expect(JSON.stringify(viaSource)).toBe(JSON.stringify(viaRegistry));
    expect(JSON.stringify(viaSource)).toContain('custom-forbidden-word');
  });
  it('falls back to the shipped rules when the policy read fails', async () => {
    const rules = await rulesSourceFrom(provider(async () => { throw new Error('store down'); }))();
    expect(rules).toEqual(DEFAULT_RULES);
  });
});
