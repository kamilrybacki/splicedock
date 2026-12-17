// The registry surface the hint index relies on: plain copies, SKILL.md text
// and change notifications that cannot break a refresh.

import { describe, expect, it } from 'vitest';
import { SkillRegistry } from '../../../../src/services/skills/registry.js';
import { createCompositeSkillSource } from '../../../../src/services/skills/composite.js';
import { ToolRegistry } from '../../../../src/services/tools/registry.js';
import { MutableSource, frontmatterOf, skillMd } from '../helpers/mutable-source.js';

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

  it('servedSkills deep-copies nested frontmatter', async () => {
    const source = new MutableSource();
    source.put('ops/alpha', { 'SKILL.md': skillMd('alpha') });
    source.entries = source.entries.map((e) => ({ ...e, frontmatter: { ...frontmatterOf(e), metadata: { tags: ['a'] } } }));
    const reg = await SkillRegistry.create({ source });
    const copy = reg.servedSkills()[0]?.frontmatter as { metadata: { tags: string[] } };
    copy.metadata.tags.push('hacked');
    expect((reg.servedSkills()[0]?.frontmatter as { metadata: { tags: string[] } }).metadata.tags).toEqual(['a']);
  });

  it('carries the upstream thirdParty flag through the composite and the registry', async () => {
    const local = new MutableSource();
    local.put('alpha', { 'SKILL.md': skillMd('alpha') });
    const upstream = new MutableSource();
    upstream.put('beta', { 'SKILL.md': skillMd('beta') });
    upstream.entries = upstream.entries.map((e) => ({ ...e, thirdParty: true as const }));
    const source = createCompositeSkillSource([
      { namespace: 'ops', source: local, label: 'local' },
      { namespace: 'up', source: upstream, label: 'up' },
    ]);
    expect((await source.scan()).map((e) => [e.path, e.thirdParty === true])).toEqual([['ops/alpha', false], ['up/beta', true]]);
    const reg = await SkillRegistry.create({ source });
    const flags = Object.fromEntries(reg.servedSkills().map((s) => [s.path, s.thirdParty]));
    expect(flags).toEqual({ 'ops/alpha': false, 'up/beta': true });
  });
});

describe('ToolRegistry.revision', () => {
  it('bumps on every mutation and not on reads', () => {
    const tools = new ToolRegistry();
    const entry = {
      id: 't1', driver: 'http', source: 'runtime',
      config: { type: 'http', name: 't1', namespace: 'test', description: 'd', method: 'GET', url: 'http://example.com', params: [], auth: { type: 'none' } },
      mcpDef: { name: 't1', inputSchema: { type: 'object' } },
    } as never;
    const r0 = tools.revision;
    tools.addRuntimeTool(entry);
    const r1 = tools.revision;
    expect(r1).toBeGreaterThan(r0);
    tools.getAllTools();
    tools.getTool('t1');
    expect(tools.revision).toBe(r1);
    tools.removeTool('t1');
    expect(tools.revision).toBeGreaterThan(r1);
  });
});
