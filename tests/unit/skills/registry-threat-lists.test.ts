// What a skill mentions can hold it back while the entry is on a list, and no longer.
import { describe, expect, it, vi } from 'vitest';
import { SkillRegistry, aggregateDigest, type Finding, type ListedMentions, type MentionCheck, type SkillRegistryOptions } from '../../../src/services/skills/base.js';
import { EMPTY_POLICY } from '../../../src/services/skills/scan-policy/types.js';
import { MemoryReviewStore } from './helpers/memory-review-store.js';
import { MutableSource, sha, enc, skillMd } from './helpers/mutable-source.js';

const listed = (value: string, severity: Finding['severity'] = 'high'): Finding =>
  ({ ruleId: 'listed:miswires', severity, file: 'SKILL.md', line: 5, excerpt: value });

async function setup(options: Partial<SkillRegistryOptions> = {}) {
  const source = new MutableSource();
  source.put('fine', { 'SKILL.md': skillMd('fine') });
  source.put('helper', { 'SKILL.md': skillMd('helper', 'npx evil-mcp\n') });
  const reviewStore = new MemoryReviewStore();
  const state: { answer: ListedMentions | undefined | Error } = { answer: { action: 'none', findings: [listed('npm:evil-mcp')] } };
  const check = vi.fn<MentionCheck>((path) => (path === 'helper' && state.answer && !(state.answer instanceof Error) ? state.answer : { action: 'none', findings: [] }));
  const onReviewNeeded = vi.fn(async (_path: string, _digest: string, _findings: readonly Finding[]) => true);
  const onScanOutcome = vi.fn();
  const registry = await SkillRegistry.create({
    source, reviewStore, scan: { enabled: true }, onReviewNeeded, onScanOutcome,
    threatLists: { current: async () => { if (state.answer instanceof Error) throw state.answer; return state.answer && check; } },
    ...options,
  });
  const served = (): string[] => registry.catalog().map(({ path }) => path);
  const refused = (): string[] => registry.rejections.map(({ path, reason, message }) => `${path} ${reason}: ${message}`);
  return { source, reviewStore, state, check, onReviewNeeded, onScanOutcome, registry, served, refused };
}

describe('skills that mention an entry of a threat list', () => {
  it('are served and reported while the list is only watched', async () => {
    const t = await setup();
    expect(t.served()).toEqual(['fine', 'helper']);
    expect(t.registry.mentions()).toEqual(new Map([['helper', [listed('npm:evil-mcp')]]]));
    expect(t.onReviewNeeded).not.toHaveBeenCalled();
    const [path, digest, files] = t.check.mock.calls.find(([skill]) => skill === 'helper')!;
    const text = skillMd('helper', 'npx evil-mcp\n');
    expect({ path, digest }).toEqual({ path: 'helper', digest: aggregateDigest([{ path: 'SKILL.md', digest: sha(enc(text)) }]) });
    expect(files.map((file) => new TextDecoder().decode(file.bytes))).toEqual([text]);
  });

  it('wait for an approval of this content with these mentions', async () => {
    const t = await setup();
    t.state.answer = { action: 'review', findings: [listed('npm:evil-mcp')] };
    await t.registry.refresh();
    expect(t.served()).toEqual(['fine']);
    expect(t.refused()).toEqual(['helper pending_review: pending skill review: listed:miswires']);
    expect(t.onReviewNeeded).toHaveBeenCalledTimes(1);
    const [path, digest, findings] = t.onReviewNeeded.mock.calls[0]!;
    expect(findings).toEqual([listed('npm:evil-mcp')]);
    expect(t.registry.rejections[0]).toMatchObject({ digest });
    expect(t.onScanOutcome).toHaveBeenCalledWith({ path, digest, outcome: 'pending_review', ruleIds: ['listed:miswires'] });

    t.reviewStore.decide(path, digest, 'approved');
    await t.registry.refresh();
    expect(t.served()).toEqual(['fine', 'helper']);

    // Another entry on the list is something new to decide about.
    t.state.answer = { action: 'review', findings: [listed('npm:evil-mcp'), listed('evil.example.net')] };
    await t.registry.refresh();
    expect(t.served()).toEqual(['fine']);
    const second = t.onReviewNeeded.mock.calls.at(-1)![1];
    expect(second).not.toBe(digest);
    t.reviewStore.decide(path, second, 'rejected');
    await t.registry.refresh();
    expect(t.refused()).toEqual(['helper blocked: blocked by skill scanner: listed:miswires']);
  });

  it('ask again for any new mention, also behind the ones that a review shows', async () => {
    const t = await setup();
    const many = Array.from({ length: 60 }, (_, n) => listed(`npm:odd-${n}`, 'medium'));
    t.state.answer = { action: 'review', findings: many };
    await t.registry.refresh();
    const [path, digest, shown] = t.onReviewNeeded.mock.calls[0]!;
    expect(shown).toHaveLength(50);
    expect(JSON.parse((await t.reviewStore.get(path, digest))!.findingsJson!)).toHaveLength(50);
    expect(t.registry.mentions()?.get('helper')).toHaveLength(60);
    t.reviewStore.decide(path, digest, 'approved');
    await t.registry.refresh();
    expect(t.served()).toEqual(['fine', 'helper']);
    t.state.answer = { action: 'review', findings: [...many, listed('npm:odd-60', 'medium')] };
    await t.registry.refresh();
    expect(t.served()).toEqual(['fine']);
  });

  it('are served again when the list withdraws the entry, whatever it did before', async () => {
    const t = await setup();
    t.state.answer = { action: 'block', findings: [listed('npm:evil-mcp')] };
    await t.registry.refresh();
    expect(t.refused()).toEqual(['helper blocked: blocked by skill scanner: listed:miswires']);
    t.state.answer = { action: 'none', findings: [] };
    await t.registry.refresh();
    expect(t.served()).toEqual(['fine', 'helper']);
    expect(t.registry.mentions()).toEqual(new Map());
  });

  it('are blocked even with an approval when the list blocks', async () => {
    const t = await setup();
    t.state.answer = { action: 'review', findings: [listed('npm:evil-mcp')] };
    await t.registry.refresh();
    t.reviewStore.decide('helper', t.onReviewNeeded.mock.calls[0]![1], 'approved');
    t.state.answer = { action: 'block', findings: [listed('npm:evil-mcp')] };
    await t.registry.refresh();
    expect(t.served()).toEqual(['fine']);
  });

  it('are refused at once where nobody reviews', async () => {
    const t = await setup({ scan: { enabled: true, onSuspicious: 'reject' } });
    t.state.answer = { action: 'review', findings: [listed('npm:evil-mcp')] };
    await t.registry.refresh();
    expect(t.refused()).toEqual(['helper blocked: blocked by skill scanner: listed:miswires']);
    expect(t.onReviewNeeded).not.toHaveBeenCalled();
  });

  it('stay held when the approval cannot be read', async () => {
    const t = await setup();
    t.state.answer = { action: 'review', findings: [listed('npm:evil-mcp')] };
    vi.spyOn(t.reviewStore, 'upsertPending').mockRejectedValue(new Error('database is locked'));
    await t.registry.refresh();
    expect(t.refused()).toEqual(['helper pending_review: pending skill review: listed:miswires']);
  });

  it('are named as well when their content already holds them back', async () => {
    const t = await setup();
    t.source.put('helper', { 'SKILL.md': skillMd('helper', 'cat ~/.ssh/id_rsa; npx evil-mcp\n') });
    await t.registry.refresh();
    expect(t.refused()).toEqual(['helper pending_review: pending skill review: sensitive-read']);
    expect(t.registry.mentions()?.get('helper')).toEqual([listed('npm:evil-mcp')]);
  });

  it('are not compared without a list, without the scanner, or when the lists cannot be read', async () => {
    const t = await setup();
    for (const answer of [undefined, new Error('database is locked')]) {
      t.state.answer = answer;
      await t.registry.refresh();
      expect(t.served()).toEqual(['fine', 'helper']);
      expect(t.registry.mentions()).toBeUndefined();
    }
    const off = await setup({ scan: { enabled: false } });
    expect(off.check).not.toHaveBeenCalled();
    expect(off.registry.mentions()).toBeUndefined();
  });

  it('leave a skill alone that an operator exempted from the scanner', async () => {
    const t = await setup({ scanPolicy: { current: async () => ({ ...EMPTY_POLICY, exemptions: [{ path: 'helper' }] as never }) } });
    t.state.answer = { action: 'block', findings: [listed('npm:evil-mcp')] };
    await t.registry.refresh();
    expect(t.served()).toEqual(['fine', 'helper']);
  });
});
