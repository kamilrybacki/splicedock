// Regression tests for the PR #63 review: strict budget, eligibility ranking,
// detach before the cap, truncated scans, per-profile pointer ranking, lazy and
// guarded index builds, and the caches.
import { describe, expect, it } from 'vitest';
import { SkillHintIndex, type HintSkillSource } from '../../../../src/services/skills/hints/index.js';
import { buildRankedInstructions } from '../../../../src/services/skills/hints/instructions.js';
import { buildSnapshot } from '../../../../src/services/skills/hints/mapping.js';
import { pointerFor } from '../../../../src/services/skills/hints/pointer.js';
import { extractRefs } from '../../../../src/services/skills/hints/refs.js';
import { createSkillHints } from '../../../../src/services/skills/hints/service.js';
import { hintSettings, type ServedSkill } from '../../../../src/services/skills/hints/types.js';
import { served } from './helpers.js';

const TOOLS = ['grafana__query', 'grafana__alerts', 'vault__read', 'gh__run'];
const uri = (p: string) => `skill://${p}/SKILL.md`;

describe('instructions budget is strict', () => {
  const forty = Array.from({ length: 40 }, (_, i) => `x/skill-${String(i).padStart(2, '0')}`);
  const snapshot = buildSnapshot(
    forty.map((path) => ({ skill: served(path, { description: `Does task ${path} well`.padEnd(60, '.') }), refs: { exact: ['vault__read'], globs: [] } })),
    { toolNames: TOOLS, settings: hintSettings() },
  );
  const visible = forty.map((path) => ({ uri: uri(path), name: path.split('/')[1] as string }));

  it('never exceeds the budget, for every budget from tiny to large', () => {
    for (let budget = 150; budget <= 1500; budget += 1) {
      const out = buildRankedInstructions({ visible, snapshot, profileTools: new Set(TOOLS), reads: new Map(), budget });
      if (out !== undefined) expect(out.text.length, `budget ${budget}`).toBeLessThanOrEqual(budget);
    }
  });

  it('holds at the reported boundaries (385 with 40 skills, 200 with 2)', () => {
    const at385 = buildRankedInstructions({ visible, snapshot, profileTools: new Set(TOOLS), reads: new Map(), budget: 385 });
    expect(at385?.text.length ?? 0).toBeLessThanOrEqual(385);
    const two = buildRankedInstructions({ visible: visible.slice(0, 2), snapshot, profileTools: new Set(TOOLS), reads: new Map(), budget: 200 });
    expect(two?.text.length ?? 0).toBeLessThanOrEqual(200);
  });
});

describe('ineligible skills do not use description slots', () => {
  it('describes an operator skill even when 8+ ineligible names sort before it', () => {
    const snapshot = buildSnapshot([{ skill: served('ops/zz-tool'), refs: { exact: [], globs: [] } }], { toolNames: TOOLS, settings: hintSettings() });
    const visible = [
      ...Array.from({ length: 10 }, (_, i) => ({ uri: uri(`imp/a${i}`), name: `a${i}` })),
      { uri: uri('ops/zz-tool'), name: 'zz-tool' },
    ];
    const out = buildRankedInstructions({ visible, snapshot, profileTools: new Set(TOOLS), reads: new Map(), budget: 1500 });
    expect(out?.text).toContain('- zz-tool: About zz-tool');
    expect(out?.text).toMatch(/Other skills: a0, a1/);
  });
});

describe('mapping', () => {
  it('applies detach before the reference cap', () => {
    const settings = hintSettings({ maxToolsPerSkill: 2, overrides: [{ skill: 'ops/a', detach: ['grafana__*'] }] });
    const snap = buildSnapshot(
      [{ skill: served('ops/a'), refs: { exact: ['vault__read', 'gh__run', 'grafana__query', 'grafana__alerts'], globs: [] } }],
      { toolNames: TOOLS, settings },
    );
    expect(snap.byUri.get(uri('ops/a'))?.tools).toEqual(['gh__run', 'vault__read']);
  });

  it('records where each link came from', () => {
    const settings = hintSettings({ overrides: [{ skill: 'ops/a', attach: ['gh__run'] }] });
    const snap = buildSnapshot([{ skill: served('ops/a'), refs: { exact: ['vault__read'], globs: [] } }], { toolNames: TOOLS, settings });
    const skill = snap.byUri.get(uri('ops/a'));
    expect(skill?.tools).toEqual(['gh__run', 'vault__read']);
    expect(skill?.linkSources).toEqual(['override', 'reference']);
  });

  it('treats a truncated reference scan as over the cap', () => {
    const body = Array.from({ length: 600 }, (_, i) => `ns${i}__tool`).join(' ') + ' vault__read';
    const refs = extractRefs({}, body);
    expect(refs.truncated).toBe(true);
    const snap = buildSnapshot([{ skill: served('ops/a'), refs }], { toolNames: TOOLS, settings: hintSettings() });
    expect(snap.byUri.get(uri('ops/a'))?.tools).toEqual([]);
  });

  it('does not mark a short body as truncated', () => {
    expect(extractRefs({}, 'vault__read and vault__read again').truncated).toBeUndefined();
  });
});

describe('per-profile pointer ranking', () => {
  const snap = buildSnapshot(
    [
      { skill: served('ops/grafana-wide'), refs: { exact: ['vault__read', 'grafana__query', 'grafana__alerts'], globs: [] } },
      { skill: served('ops/gh-wide'), refs: { exact: ['vault__read', 'gh__run'], globs: [] } },
    ],
    { toolNames: TOOLS, settings: hintSettings() },
  );
  const all = () => true;

  it('picks the skill covering more of this profile\'s tools', () => {
    const vaultAndGh = pointerFor(snap, 'vault__read', all, 1, { profileTools: new Set(['vault__read', 'gh__run']), reads: new Map() });
    expect(vaultAndGh?.line).toContain('Related skills: gh-wide.');
    const vaultAndGrafana = pointerFor(snap, 'vault__read', all, 1, { profileTools: new Set(['vault__read', 'grafana__query', 'grafana__alerts']), reads: new Map() });
    expect(vaultAndGrafana?.line).toContain('Related skills: grafana-wide.');
  });

  it('uses 24 h reads to break coverage ties', () => {
    const p = pointerFor(snap, 'vault__read', all, 1, { profileTools: new Set(['vault__read']), reads: new Map([['ops/grafana-wide', 3]]) });
    expect(p?.line).toContain('Related skills: grafana-wide.');
  });
});

function indexFixture(skills: ServedSkill[], body = 'vault__read') {
  const reads: string[] = [];
  const gates: Array<() => void> = [];
  let hold = false;
  let listener: (() => void) | undefined;
  let revision = 0;
  let toolNameCalls = 0;
  const source: HintSkillSource = {
    servedSkills: () => skills,
    readSkillMd: async (u) => {
      reads.push(u);
      if (hold) await new Promise<void>((resolve) => gates.push(resolve));
      return body;
    },
    onCatalogChanged: (cb) => { listener = cb; return () => { listener = undefined; }; },
  };
  const index = new SkillHintIndex({
    source,
    toolNames: () => { toolNameCalls += 1; return TOOLS; },
    toolRevision: () => revision,
    settings: hintSettings(),
  });
  return {
    index, reads,
    hold: (on: boolean) => { hold = on; },
    release: () => { for (const g of gates.splice(0)) g(); },
    fire: () => listener?.(),
    bump: () => { revision += 1; },
    toolNameCalls: () => toolNameCalls,
  };
}

describe('SkillHintIndex builds', () => {
  it('reads nothing until hints are wanted, then builds once', async () => {
    const f = indexFixture([served('ops/a')]);
    f.index.start();
    f.fire();
    await f.index.settled();
    expect(f.reads).toEqual([]);
    await f.index.ensureBuilt();
    expect(f.reads).toEqual([uri('ops/a')]);
    await f.index.ensureBuilt();
    expect(f.reads).toHaveLength(1);
  });

  it('toggle off: the service never asks the index to build', async () => {
    const f = indexFixture([served('ops/a')]);
    f.index.start();
    const port = createSkillHints({
      index: f.index, settings: hintSettings(), flags: { isEnabled: async () => false }, flagKey: 'k',
      catalog: { visibleSkillRefs: () => [], admitsUri: () => true },
    });
    await port.instructions(['**'], TOOLS);
    await port.pointers(['**'], TOOLS);
    expect(f.reads).toEqual([]);
  });

  it('a superseded build stops reading and does not publish its result', async () => {
    const skills = Array.from({ length: 20 }, (_, i) => served(`ops/s${i}`));
    const f = indexFixture(skills);
    f.index.start();
    f.hold(true);
    const first = f.index.ensureBuilt();
    await Promise.resolve();
    expect(f.reads).toHaveLength(8); // first batch in flight
    skills.splice(1);
    f.fire(); // wanted, so a second build starts and supersedes the first
    f.hold(false);
    f.release();
    await first;
    await f.index.settled();
    // The first build stopped after its first batch; the second read one skill.
    expect(f.reads).toHaveLength(9);
    expect([...f.index.snapshot().byUri.keys()]).toEqual([uri('ops/s0')]);
  });

  it('reuses extracted references while the SKILL.md digest is unchanged', async () => {
    const skills = [served('ops/a', { skillMdDigest: 'd1' })];
    const f = indexFixture(skills);
    f.index.start();
    await f.index.ensureBuilt();
    f.fire();
    await f.index.settled();
    expect(f.reads).toHaveLength(1);
    skills[0] = served('ops/a', { skillMdDigest: 'd2' });
    f.fire();
    await f.index.settled();
    expect(f.reads).toHaveLength(2);
  });

  it('re-resolves the snapshot only when the tool revision changes', async () => {
    const f = indexFixture([served('ops/a')]);
    f.index.start();
    await f.index.ensureBuilt();
    const one = f.index.snapshot();
    expect(f.index.snapshot()).toBe(one);
    expect(f.toolNameCalls()).toBe(1);
    f.bump();
    expect(f.index.snapshot()).not.toBe(one);
    expect(f.toolNameCalls()).toBe(2);
  });
});
