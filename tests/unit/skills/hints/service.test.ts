import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLogSink } from '../../../../src/common/logger.js';
import { SkillHintIndex, type HintSkillSource } from '../../../../src/services/skills/hints/index.js';
import { createSkillHints } from '../../../../src/services/skills/hints/service.js';
import { hintSettings, type ServedSkill } from '../../../../src/services/skills/hints/types.js';
import { served } from './helpers.js';

const TOOLS = ['vault__read', 'gh__run'];

function fixture(opts: { skills?: ServedSkill[]; bodies?: Record<string, string>; settings?: Parameters<typeof hintSettings>[0]; revision?: () => number } = {}) {
  const skills = opts.skills ?? [
    served('ops/vault-help', { description: 'Reading secrets safely' }),
    served('ops/pr-flow', { description: 'Pull request flow' }),
  ];
  const bodies = opts.bodies ?? { 'skill://ops/vault-help/SKILL.md': 'Use vault__read first.', 'skill://ops/pr-flow/SKILL.md': 'Call gh__run.' };
  let listener: (() => void) | undefined;
  const source: HintSkillSource = {
    servedSkills: () => skills,
    readSkillMd: async (uri) => {
      const body = bodies[uri];
      if (body === undefined) throw new Error('ENOENT');
      return body;
    },
    onCatalogChanged: (cb) => { listener = cb; return () => { listener = undefined; }; },
  };
  const settings = hintSettings(opts.settings);
  const reads: string[] = [];
  const counted: HintSkillSource = { ...source, readSkillMd: async (uri) => { reads.push(uri); return source.readSkillMd(uri); } };
  let revision = 0;
  const index = new SkillHintIndex({ source: counted, toolNames: () => TOOLS, toolRevision: opts.revision ?? (() => revision), settings });
  const catalog = {
    visibleSkillRefs: (globs: readonly string[]) => (globs.length === 0 ? [] : skills.map((s) => ({ uri: s.uri, name: s.name }))),
    admitsUri: (uri: string, globs: readonly string[]) => globs.length > 0 && skills.some((s) => s.uri === uri),
  };
  return { skills, index, catalog, settings, reads, fire: () => listener?.(), bumpTools: () => { revision += 1; } };
}

afterEach(() => setLogSink(() => {}));

describe('SkillHintIndex', () => {
  it('builds links from SKILL.md bodies for operator skills', async () => {
    const f = fixture();
    f.index.start();
    await f.index.ensureBuilt();
    expect(f.index.snapshot().candidatesByTool.get('vault__read')).toEqual(['skill://ops/vault-help/SKILL.md']);
  });

  it('ignores import, learn and third-party (upstream) skills', async () => {
    const f = fixture({
      skills: [
        served('ops/a'),
        served('imp/b', { origin: 'import' }),
        served('lrn/c', { origin: 'learn' }),
        served('up/d', { thirdParty: true }),
      ],
      bodies: Object.fromEntries(['a', 'b', 'c', 'd'].map((n) => [`skill://${n === 'a' ? 'ops' : n === 'b' ? 'imp' : n === 'c' ? 'lrn' : 'up'}/${n}/SKILL.md`, 'vault__read'])),
    });
    f.index.start();
    await f.index.ensureBuilt();
    expect([...f.index.snapshot().byUri.keys()]).toEqual(['skill://ops/a/SKILL.md']);
  });

  it('falls back to frontmatter refs when SKILL.md cannot be read, without logging content', async () => {
    const lines: string[] = [];
    setLogSink((l) => lines.push(l));
    const f = fixture({
      skills: [served('ops/a', { frontmatter: { name: 'a', description: 'd', tools: ['gh__run'] } })],
      bodies: {},
    });
    f.index.start();
    await f.index.ensureBuilt();
    expect(f.index.snapshot().byUri.get('skill://ops/a/SKILL.md')?.tools).toEqual(['gh__run']);
    expect(lines.join('')).toContain('ops/a');
  });

  it('rebuilds when the catalog changes and drops the old mapping', async () => {
    const f = fixture();
    f.index.start();
    await f.index.ensureBuilt();
    f.skills.length = 0;
    f.fire();
    await f.index.settled();
    expect(f.index.snapshot().byUri.size).toBe(0);
  });

  it('logs a skill over the cap by path and count, linking none', async () => {
    const lines: string[] = [];
    setLogSink((l) => lines.push(l));
    const f = fixture({ settings: { maxToolsPerSkill: 1 }, bodies: { 'skill://ops/vault-help/SKILL.md': 'vault__read gh__run', 'skill://ops/pr-flow/SKILL.md': '' } });
    f.index.start();
    await f.index.ensureBuilt();
    expect(f.index.snapshot().byUri.get('skill://ops/vault-help/SKILL.md')?.tools).toEqual([]);
    expect(lines.join('')).toContain('"references":2');
  });

  it('warns once when pins overflow the budget', async () => {
    const lines: string[] = [];
    setLogSink((l) => lines.push(l));
    const f = fixture({
      skills: Array.from({ length: 12 }, (_, i) => served(`p/s${i}`)),
      bodies: {},
      settings: { pin: ['p/*'] },
    });
    f.index.start();
    await f.index.ensureBuilt();
    f.index.snapshot();
    f.index.snapshot();
    expect(lines.filter((l) => l.includes('pinned skills exceed'))).toHaveLength(1);
  });
});

describe('createSkillHints', () => {
  const build = async (flag: boolean | 'throws', over: Parameters<typeof fixture>[0] = {}, extra: { usage?: unknown; metrics?: unknown } = {}) => {
    const f = fixture(over);
    f.index.start();
    await f.index.settled();
    const inc = vi.fn();
    const port = createSkillHints({
      index: f.index,
      settings: f.settings,
      flags: { isEnabled: async () => { if (flag === 'throws') throw new Error('db down'); return flag; } },
      flagKey: 'skills.discoveryHints',
      catalog: f.catalog,
      usage: extra.usage as never,
      metrics: { skillHints: { inc } } as never,
    });
    return { f, port, inc };
  };

  it('toggle off: no instructions block and no pointers', async () => {
    const { port, inc } = await build(false);
    expect(await port.instructions(['**'], TOOLS)).toBeUndefined();
    expect((await port.pointers(['**'], TOOLS)).size).toBe(0);
    expect(inc).not.toHaveBeenCalled();
  });

  it('a throwing flag lookup means off', async () => {
    const { port } = await build('throws');
    expect(await port.instructions(['**'], TOOLS)).toBeUndefined();
    expect((await port.pointers(['**'], TOOLS)).size).toBe(0);
  });

  it('toggle on: ranked instructions and pointers, counted once per skill', async () => {
    const { port, inc } = await build(true);
    const text = await port.instructions(['**'], TOOLS);
    expect(text).toContain('- vault-help: Reading secrets safely');
    const lines = await port.pointers(['**'], TOOLS);
    expect(lines.get('vault__read')).toBe('Related skills: vault-help. Read one with skills__get before using this tool for that work.');
    expect(inc).toHaveBeenCalledWith({ surface: 'tool', skill: 'ops/vault-help' });
    expect(inc).toHaveBeenCalledWith({ surface: 'instructions', skill: 'ops/pr-flow' });
  });

  it('a profile with no skill globs gets nothing', async () => {
    const { port } = await build(true);
    expect(await port.instructions([], TOOLS)).toBeUndefined();
    expect((await port.pointers([], TOOLS)).size).toBe(0);
  });

  it('uses usage stats for ranking and survives a failing usage store', async () => {
    const reads = { stats: async () => new Map([['ops/pr-flow', { reads24h: 5 }]]) };
    const a = await build(true, {}, { usage: reads });
    const text = (await a.port.instructions(['**'], TOOLS)) ?? '';
    expect(text.indexOf('- pr-flow')).toBeLessThan(text.indexOf('- vault-help'));
    const b = await build(true, {}, { usage: { stats: async () => { throw new Error('db'); } } });
    expect(await b.port.instructions(['**'], TOOLS)).toContain('- pr-flow');
  });

  it('fails to no hints when the index throws', async () => {
    const f = fixture();
    const broken = { ensureBuilt: async () => {}, snapshot: () => { throw new Error('boom'); } } as unknown as SkillHintIndex;
    const port = createSkillHints({ index: broken, settings: f.settings, flags: { isEnabled: async () => true }, flagKey: 'k', catalog: f.catalog });
    expect(await port.instructions(['**'], TOOLS)).toBeUndefined();
    expect((await port.pointers(['**'], TOOLS)).size).toBe(0);
  });
});
