// Failure paths and lifecycle edges of the hint index and service (ADR 0019):
// every failure must resolve to "no hint", never to an error or a hung request.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLogSink } from '../../../../src/common/logger.js';
import { SkillHintIndex, type HintSkillSource } from '../../../../src/services/skills/hints/index.js';
import { createSkillHints, skillLinks } from '../../../../src/services/skills/hints/service.js';
import { hintSettings, type ServedSkill } from '../../../../src/services/skills/hints/types.js';
import { served } from './helpers.js';

const FLAG = 'skills.discoveryHints';
const on = { isEnabled: async () => true };

function source(skills: () => readonly ServedSkill[], read: (uri: string) => Promise<string>): HintSkillSource & { fire(): void } {
  let listener: (() => void) | undefined;
  return {
    servedSkills: skills,
    readSkillMd: read,
    onCatalogChanged: (cb) => { listener = cb; return () => { listener = undefined; }; },
    fire: () => listener?.(),
  };
}

const catalog = {
  visibleSkillRefs: () => [{ uri: 'skill://ops/a/SKILL.md', name: 'a' }],
  admitsUri: () => true,
};

function capture(): string[] {
  const lines: string[] = [];
  setLogSink((line) => lines.push(line));
  return lines;
}

afterEach(() => {
  setLogSink(() => {});
  vi.useRealTimers();
});

describe('hint service build wait', () => {
  it('answers without hints when the first build is slower than the wait, and hints once it lands', async () => {
    vi.useFakeTimers();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const src = source(() => [served('ops/a')], async () => { await gate; return 'Use vault__read.'; });
    const index = new SkillHintIndex({ source: src, toolNames: () => ['vault__read'], settings: hintSettings() });
    const hints = createSkillHints({ index, settings: hintSettings(), flags: on, flagKey: FLAG, catalog, buildWaitMs: 100 });

    const pending = hints.pointers(['**'], ['vault__read']);
    await vi.advanceTimersByTimeAsync(100);
    expect((await pending).size).toBe(0);

    release?.();
    await index.settled();
    const later = await hints.pointers(['**'], ['vault__read']);
    expect(later.get('vault__read')).toContain('a');
  });

  it('the instructions block also gives up after the wait', async () => {
    vi.useFakeTimers();
    const src = source(() => [served('ops/a')], () => new Promise<string>(() => {}));
    const index = new SkillHintIndex({ source: src, toolNames: () => ['vault__read'], settings: hintSettings() });
    const hints = createSkillHints({ index, settings: hintSettings(), flags: on, flagKey: FLAG, catalog, buildWaitMs: 50 });

    const pending = hints.instructions(['**'], ['vault__read']);
    await vi.advanceTimersByTimeAsync(50);
    await expect(pending).resolves.toBeUndefined();
  });
});

describe('SkillHintIndex lifecycle', () => {
  it('stop() forgets that hints were wanted, so a catalog change after restart reads nothing', async () => {
    const read = vi.fn(async () => 'vault__read');
    const src = source(() => [served('ops/a')], read);
    const index = new SkillHintIndex({ source: src, toolNames: () => ['vault__read'], settings: hintSettings() });
    index.start();
    await index.ensureBuilt();
    expect(read).toHaveBeenCalledTimes(1);

    index.stop();
    index.start();
    src.fire();
    await index.settled();
    expect(read).toHaveBeenCalledTimes(1);

    await index.ensureBuilt();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('reports an over-cap skill once, not again on every tool-set change', async () => {
    const lines = capture();
    let revision = 0;
    const index = new SkillHintIndex({
      source: source(() => [served('ops/a')], async () => 'vault__read gh__run'),
      toolNames: () => ['vault__read', 'gh__run'],
      toolRevision: () => revision,
      settings: hintSettings({ maxToolsPerSkill: 1 }),
    });
    await index.ensureBuilt();
    index.snapshot();
    revision += 1;
    index.snapshot();
    expect(lines.filter((line) => line.includes('too many tools'))).toHaveLength(1);
  });
});

describe('SkillHintIndex failure paths', () => {
  it('a throwing served-skill list leaves an empty index and logs no skill content', async () => {
    const lines = capture();
    const index = new SkillHintIndex({
      source: source(() => { throw new Error('registry down'); }, async () => 'SECRET BODY'),
      toolNames: () => ['vault__read'],
      settings: hintSettings(),
    });
    await index.ensureBuilt();
    expect(index.snapshot().byUri.size).toBe(0);
    expect(lines.some((line) => line.includes('could not build the index'))).toBe(true);
    expect(lines.join('\n')).not.toContain('SECRET BODY');
  });

  it('a throwing pin-budget check is logged, not thrown from start()', () => {
    const lines = capture();
    const index = new SkillHintIndex({
      source: source(() => { throw new Error('boom'); }, async () => ''),
      toolNames: () => [],
      settings: hintSettings({ pin: ['ops/**'] }),
    });
    expect(() => index.start()).not.toThrow();
    expect(lines.some((line) => line.includes('could not check the pin budget'))).toBe(true);
  });

  it('a throwing tool list resolves the snapshot to empty', async () => {
    const lines = capture();
    let fail = false;
    const index = new SkillHintIndex({
      source: source(() => [served('ops/a')], async () => 'vault__read'),
      toolNames: () => { if (fail) throw new Error('tools down'); return ['vault__read']; },
      settings: hintSettings(),
    });
    await index.ensureBuilt();
    fail = true;
    expect(index.snapshot().byUri.size).toBe(0);
    expect(lines.some((line) => line.includes('could not resolve the mapping'))).toBe(true);
  });
});

describe('skillLinks', () => {
  const index = (): SkillHintIndex => new SkillHintIndex({
    source: source(() => [served('ops/a')], async () => 'vault__read'),
    toolNames: () => ['vault__read'],
    settings: hintSettings(),
  });

  it('is undefined while the toggle is off', async () => {
    await expect(skillLinks(index(), { isEnabled: async () => false }, FLAG)).resolves.toBeUndefined();
  });

  it('lists links with their source when on', async () => {
    const links = await skillLinks(index(), on, FLAG);
    expect(links?.get('ops/a')).toEqual([{ tool: 'vault__read', source: 'reference' }]);
  });

  it('is undefined when the toggle read throws', async () => {
    const lines = capture();
    const flags = { isEnabled: async (): Promise<boolean> => { throw new Error('flags down'); } };
    await expect(skillLinks(index(), flags, FLAG)).resolves.toBeUndefined();
    expect(lines.some((line) => line.includes('skill hint links unavailable'))).toBe(true);
  });
});
