import { describe, expect, it, vi } from 'vitest';
import { buildSnapshot } from '../../../../src/services/skills/hints/mapping.js';
import { hintSettings } from '../../../../src/services/skills/hints/types.js';
import { served } from './helpers.js';

const TOOLS = ['grafana__query', 'grafana__alerts', 'vault__read', 'gh__run'];

function link(path: string, exact: string[], globs: string[] = []) {
  return { skill: served(path), refs: { exact, globs } };
}

describe('buildSnapshot', () => {
  it('links the registry tools a skill references', () => {
    const snap = buildSnapshot([link('ops/a', ['vault__read', 'ghost__tool'])], { toolNames: TOOLS, settings: hintSettings() });
    expect(snap.byUri.get('skill://ops/a/SKILL.md')?.tools).toEqual(['vault__read']);
    expect(snap.candidatesByTool.get('vault__read')).toEqual(['skill://ops/a/SKILL.md']);
  });

  it('expands frontmatter globs', () => {
    const snap = buildSnapshot([link('ops/a', [], ['grafana__*'])], { toolNames: TOOLS, settings: hintSettings() });
    expect(snap.byUri.get('skill://ops/a/SKILL.md')?.tools).toEqual(['grafana__alerts', 'grafana__query']);
  });

  it('links a skill over maxToolsPerSkill to none and reports it', () => {
    const onOverCap = vi.fn();
    const snap = buildSnapshot([link('ops/a', [], ['grafana__*'])], {
      toolNames: TOOLS, settings: hintSettings({ maxToolsPerSkill: 1 }), onOverCap,
    });
    expect(snap.byUri.get('skill://ops/a/SKILL.md')?.tools).toEqual([]);
    expect(onOverCap).toHaveBeenCalledWith('ops/a', 2);
  });

  it('applies override attach and detach, detach winning', () => {
    const settings = hintSettings({
      overrides: [{ skill: 'ops/*', attach: ['gh__run', 'vault__read'], detach: ['vault__read'] }],
    });
    const snap = buildSnapshot([link('ops/a', ['vault__read', 'grafana__query'])], { toolNames: TOOLS, settings });
    expect(snap.byUri.get('skill://ops/a/SKILL.md')?.tools).toEqual(['gh__run', 'grafana__query']);
  });

  it('keeps every override link even past maxToolsPerSkill, references fill only free slots', () => {
    const many = Array.from({ length: 30 }, (_, i) => `ns__t${String(i).padStart(2, '0')}`);
    const settings = hintSettings({ maxToolsPerSkill: 12, overrides: [{ skill: 'ops/a', attach: ['ns__*'] }] });
    const snap = buildSnapshot([link('ops/a', ['vault__read'])], { toolNames: [...many, 'vault__read'], settings });
    const tools = snap.byUri.get('skill://ops/a/SKILL.md')?.tools ?? [];
    expect(tools).toHaveLength(30);
    expect(tools).not.toContain('vault__read');

    const roomy = buildSnapshot([link('ops/a', ['vault__read', 'gh__run'])], {
      toolNames: TOOLS, settings: hintSettings({ maxToolsPerSkill: 2, overrides: [{ skill: 'ops/a', attach: ['grafana__query'] }] }),
    });
    expect(roomy.byUri.get('skill://ops/a/SKILL.md')?.tools).toHaveLength(2);
    expect(roomy.byUri.get('skill://ops/a/SKILL.md')?.tools).toContain('grafana__query');
  });

  it('an attached tool the skill also references is not counted twice', () => {
    const onOverCap = vi.fn();
    const settings = hintSettings({ maxToolsPerSkill: 1, overrides: [{ skill: 'ops/a', attach: ['vault__read'] }] });
    const snap = buildSnapshot([link('ops/a', ['vault__read'])], { toolNames: TOOLS, settings, onOverCap });
    expect(snap.byUri.get('skill://ops/a/SKILL.md')?.tools).toEqual(['vault__read']);
    expect(onOverCap).not.toHaveBeenCalled();
  });

  it('an override attaches even when the skill references nothing or is over the cap', () => {
    const settings = hintSettings({ maxToolsPerSkill: 1, overrides: [{ skill: 'ops/a', attach: ['gh__run'] }] });
    const snap = buildSnapshot([link('ops/a', [], ['grafana__*'])], { toolNames: TOOLS, settings });
    expect(snap.byUri.get('skill://ops/a/SKILL.md')?.tools).toEqual(['gh__run']);
  });

  it('ranks candidates per tool by pin, coverage, then name', () => {
    const settings = hintSettings({ pin: ['ops/pinned'] });
    const snap = buildSnapshot(
      [link('ops/zeta', ['vault__read']), link('ops/alpha', ['vault__read', 'gh__run']), link('ops/pinned', ['vault__read']), link('ops/beta', ['vault__read'])],
      { toolNames: TOOLS, settings },
    );
    expect(snap.candidatesByTool.get('vault__read')).toEqual([
      'skill://ops/pinned/SKILL.md', 'skill://ops/alpha/SKILL.md', 'skill://ops/beta/SKILL.md', 'skill://ops/zeta/SKILL.md',
    ]);
  });

  it('marks pinned skills even when they link to nothing', () => {
    const snap = buildSnapshot([link('style/prose', [])], { toolNames: TOOLS, settings: hintSettings({ pin: ['style/*'] }) });
    expect(snap.byUri.get('skill://style/prose/SKILL.md')?.pinned).toBe(true);
  });

  it('does not mutate its inputs', () => {
    const settings = hintSettings({ pin: ['a'] });
    const frozen = Object.freeze([link('ops/a', ['vault__read'])]);
    expect(() => buildSnapshot(frozen, { toolNames: Object.freeze([...TOOLS]), settings })).not.toThrow();
  });
});
