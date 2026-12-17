// The registry surface the hint index relies on: plain copies, SKILL.md text
// and change notifications that cannot break a refresh.

import { describe, expect, it } from 'vitest';
import { SkillRegistry } from '../../../../src/services/skills/registry.js';
import { MutableSource, skillMd } from '../helpers/mutable-source.js';

async function registry() {
  const source = new MutableSource();
  source.put('ops/alpha', { 'SKILL.md': skillMd('alpha', 'Use vault__read.\n') });
  return { source, reg: await SkillRegistry.create({ source }) };
}

describe('SkillRegistry hint hooks', () => {
  it('servedSkills returns copies: mutating them does not touch the catalog', async () => {
    const { reg } = await registry();
    const first = reg.servedSkills();
    expect(first.map((s) => s.path)).toEqual(['ops/alpha']);
    expect(first[0]?.origin).toBe('operator');
    (first[0]?.frontmatter as Record<string, unknown>).name = 'hacked';
    expect(reg.servedSkills()[0]?.frontmatter.name).toBe('alpha');
  });

  it('readSkillMarkdown returns the SKILL.md text', async () => {
    const { reg } = await registry();
    const uri = reg.servedSkills()[0]?.uri ?? '';
    expect(await reg.readSkillMarkdown(uri)).toContain('Use vault__read.');
  });

  it('notifies listeners after a refresh, supports unsubscribe, and survives a throwing listener', async () => {
    const { source, reg } = await registry();
    let calls = 0;
    reg.onCatalogChanged(() => { throw new Error('listener bug'); });
    const off = reg.onCatalogChanged(() => { calls += 1; });
    source.put('ops/beta', { 'SKILL.md': skillMd('beta') });
    await expect(reg.refresh()).resolves.toEqual([]);
    expect(calls).toBe(1);
    expect(reg.servedSkills().map((s) => s.path).sort()).toEqual(['ops/alpha', 'ops/beta']);
    off();
    await reg.refresh();
    expect(calls).toBe(1);
  });
});
