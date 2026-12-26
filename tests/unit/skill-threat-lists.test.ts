import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IndicatorInput } from '../../src/contracts/outbound/dockwatch.js';
import type { SourceMode } from '../../src/contracts/outbound/dockwatch-sources.js';
import { createSkillThreatLists, watchSkillThreatLists } from '../../src/skill-threat-lists.js';

const MISWIRES = 'custom:miswires';
const bad: IndicatorInput = { kind: 'package', value: 'npm:evil-mcp@1.0.2', severity: 'malicious' } as IndicatorInput;
const odd: IndicatorInput = { kind: 'package', value: 'npm:evil-mcp', severity: 'suspicious' } as IndicatorInput;
const skill = [{ path: 'SKILL.md', bytes: new TextEncoder().encode('---\nname: x\n---\nnpx evil-mcp@1.0.2\n') }];

function setup(modes: Record<string, SourceMode> = { [MISWIRES]: 'audit' }) {
  const state = { modes, lists: { [MISWIRES]: [bad, odd] } as Record<string, IndicatorInput[]>, revision: 1, enabled: true, blocking: true, fails: false };
  const listIndicators = vi.fn(async (source: string) => state.lists[source] ?? []);
  const onMention = vi.fn();
  const lists = createSkillThreatLists({
    repo: {
      currentSnapshot: async (source) => {
        if (state.fails) throw new Error('database is locked');
        return state.lists[source] ? { source, revision: state.revision, publishedAt: 1 } as never : null;
      },
      listIndicators,
    },
    active: async () => new Map(Object.entries(state.modes)),
    enabled: async () => state.enabled, blocking: async () => state.blocking, onMention,
  });
  const check = async (digest = 'sha256:1') => (await lists.current())?.('helper', digest, skill);
  return { state, lists, check, listIndicators, onMention };
}

describe('the threat lists that skills are compared with', () => {
  it('report what a skill mentions, with the place', async () => {
    const t = setup();
    expect(await t.check()).toEqual({
      action: 'none',
      findings: [
        { ruleId: 'listed:miswires', severity: 'high', file: 'SKILL.md', line: 4, excerpt: 'npm:evil-mcp@1.0.2' },
        { ruleId: 'listed:miswires', severity: 'medium', file: 'SKILL.md', line: 4, excerpt: 'npm:evil-mcp' },
      ],
    });
  });

  it.each<[SourceMode, IndicatorInput[], string]>([
    ['audit', [bad, odd], 'none'],
    ['review', [odd], 'review'],
    ['review', [bad], 'review'],
    ['block', [odd], 'review'],
    ['block', [odd, bad], 'block'],
    ['block', [bad, odd], 'block'],
    ['block', [], 'none'],
  ])('follow the mode of the source: %s', async (mode, indicators, action) => {
    const t = setup({ [MISWIRES]: mode });
    t.state.lists[MISWIRES] = indicators;
    expect((await t.check())?.action).toBe(action);
    t.state.blocking = false;
    expect((await t.check())?.action).toBe('none');
  });

  it('are the featured ones that are on and have a list', async () => {
    const other = setup({ 'custom:threatcafe': 'block' });
    other.state.lists['custom:threatcafe'] = [bad];
    expect(await other.check()).toBeUndefined();
    expect(other.listIndicators).not.toHaveBeenCalled();

    const t = setup();
    t.state.enabled = false;
    expect(await t.check()).toBeUndefined();
    t.state.enabled = true;
    delete t.state.lists[MISWIRES];
    expect(await t.check()).toBeUndefined();
  });

  it('log each mention once for each thing that it does', async () => {
    const t = setup();
    await t.check();
    await t.check('sha256:2');
    expect(t.onMention.mock.calls.map(([info]) => info)).toEqual([
      { skill: 'helper', source: MISWIRES, mention: 'npm:evil-mcp@1.0.2', label: 'malicious', mode: 'audit', held: false },
      { skill: 'helper', source: MISWIRES, mention: 'npm:evil-mcp', label: 'suspicious', mode: 'audit', held: false },
    ]);
    t.state.modes = { [MISWIRES]: 'review' };
    await t.check();
    expect(t.onMention).toHaveBeenCalledTimes(4);
    expect(t.onMention.mock.lastCall![0]).toMatchObject({ mode: 'review', held: true });
  });

  it('are outdated after a change that matters, and only then', async () => {
    const t = setup();
    expect(await t.lists.outdated()).toBe(true); // never scanned with them
    await t.check();
    expect(await t.lists.outdated()).toBe(false);
    t.state.revision = 2; // the same list, downloaded again
    expect(await t.lists.outdated()).toBe(false);
    for (const change of [
      () => { t.state.revision = 3; t.state.lists[MISWIRES] = [bad]; },
      () => { t.state.modes = { [MISWIRES]: 'block' }; },
      () => { t.state.blocking = false; },
      () => { t.state.enabled = false; },
    ]) {
      change();
      expect(await t.lists.outdated()).toBe(true);
      await t.check();
      expect(await t.lists.outdated()).toBe(false);
    }
  });

  it('read each list once, and are read again after the database failed', async () => {
    const t = setup();
    await t.check();
    await t.check();
    expect(t.listIndicators).toHaveBeenCalledTimes(1);
    t.state.fails = true;
    await expect(t.lists.current()).rejects.toThrow();
    expect(await t.lists.outdated()).toBe(false);
    t.state.fails = false;
    expect(await t.lists.outdated()).toBe(true);
  });
});

describe('the watch over the lists', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('scans the skills again when the lists are outdated, now and in intervals', async () => {
    vi.useFakeTimers();
    let outdated = false;
    const rescan = vi.fn(async () => { outdated = false; });
    const watch = watchSkillThreatLists({ outdated: async () => outdated }, rescan, 1000);
    watch.look();
    await vi.advanceTimersByTimeAsync(0);
    expect(rescan).not.toHaveBeenCalled();
    outdated = true;
    watch.look();
    await vi.advanceTimersByTimeAsync(0);
    expect(rescan).toHaveBeenCalledTimes(1);
    outdated = true; // on another replica
    await vi.advanceTimersByTimeAsync(1000);
    expect(rescan).toHaveBeenCalledTimes(2);
    watch.stop();
    outdated = true;
    await vi.advanceTimersByTimeAsync(5000);
    expect(rescan).toHaveBeenCalledTimes(2);
  });

  it('looks once more after a change during a scan, and survives a failed one', async () => {
    const first = Promise.withResolvers<void>();
    const rescan = vi.fn<() => Promise<void>>().mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error('disk')).mockResolvedValue(undefined);
    const watch = watchSkillThreatLists({ outdated: async () => true }, rescan, 1_000_000);
    watch.look();
    watch.look();
    watch.look();
    first.resolve();
    await vi.waitFor(() => expect(rescan).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 5));
    watch.look();
    await vi.waitFor(() => expect(rescan).toHaveBeenCalledTimes(3));
    watch.stop();
  });
});
