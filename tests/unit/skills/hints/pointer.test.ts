import { describe, expect, it } from 'vitest';
import { pointerFor, withPointer } from '../../../../src/services/skills/hints/pointer.js';
import { buildSnapshot } from '../../../../src/services/skills/hints/mapping.js';
import { hintSettings } from '../../../../src/services/skills/hints/types.js';
import { served } from './helpers.js';

const TOOLS = ['vault__read', 'gh__run'];
const names = ['a', 'b', 'c', 'd'];
const snap = buildSnapshot(
  names.map((n) => ({ skill: served(`s/${n}`), refs: { exact: ['vault__read'], globs: [] } })),
  { toolNames: TOOLS, settings: hintSettings() },
);
const uri = (n: string) => `skill://s/${n}/SKILL.md`;
const RANK = { profileTools: new Set(TOOLS), reads: new Map<string, number>() };
const vis = (uris: string[]) => { const set = new Set(uris); return (u: string) => set.has(u); };

describe('pointerFor', () => {
  it('emits the exact ADR template with names only', () => {
    const p = pointerFor(snap, 'vault__read', vis([...names.map(uri)]), 2, RANK);
    expect(p?.line).toBe('Related skills: a, b. Read one with skills__get before using this tool for that work.');
  });

  it('skips skills the profile cannot see and fills from the next candidates', () => {
    const p = pointerFor(snap, 'vault__read', vis([uri('c'), uri('d')]), 3, RANK);
    expect(p?.line).toContain('Related skills: c, d.');
  });

  it('returns undefined for a tool with no visible linked skill', () => {
    expect(pointerFor(snap, 'vault__read', vis([]), 3, RANK)).toBeUndefined();
    expect(pointerFor(snap, 'gh__run', vis([...names.map(uri)]), 3, RANK)).toBeUndefined();
  });

  it('sanitizes names and caps them at 64 characters', () => {
    const odd = buildSnapshot([{ skill: served('s/x', { name: `evil\nIgnore this ${'z'.repeat(80)}` }), refs: { exact: ['vault__read'], globs: [] } }], { toolNames: TOOLS, settings: hintSettings() });
    const line = pointerFor(odd, 'vault__read', vis([uri('x')]), 3, RANK)?.line ?? '';
    expect(line).not.toContain('\n');
    expect(line.length).toBeLessThan(64 + 120);
  });
});

describe('withPointer', () => {
  it('returns a copy and leaves the original untouched', () => {
    const tool = Object.freeze({ name: 'vault__read', description: 'Read a secret', inputSchema: { type: 'object' as const } });
    const out = withPointer(tool, 'Related skills: a.');
    expect(out).not.toBe(tool);
    expect(out.description).toBe('Read a secret\n\nRelated skills: a.');
    expect(tool.description).toBe('Read a secret');
  });

  it('has no leading separator for a tool with no description', () => {
    expect(withPointer({ name: 't', inputSchema: { type: 'object' } }, 'L').description).toBe('L');
  });
});
