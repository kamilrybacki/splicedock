import { describe, expect, it } from 'vitest';
import { skillsConfigSchema } from '../../../../src/config/schema.js';
import { createPrometheusMetrics } from '../../../../src/services/metrics/adapters/prometheus/index.js';
import { FEATURES, SKILLS_DISCOVERY_HINTS } from '../../../../src/services/runtime-settings/index.js';

describe('skills.discoveryHints config', () => {
  it('is optional: absent leaves it undefined', () => {
    expect(skillsConfigSchema.parse({}).discoveryHints).toBeUndefined();
  });

  it('applies the documented defaults', () => {
    const parsed = skillsConfigSchema.parse({ discoveryHints: {} }).discoveryHints;
    expect(parsed).toEqual({ maxToolsPerSkill: 12, maxSkillsPerTool: 3, instructionsBudget: 1500, pin: [], overrides: [] });
  });

  it('accepts pins and overrides', () => {
    const parsed = skillsConfigSchema.parse({
      discoveryHints: { pin: ['style/*'], overrides: [{ skill: 'ops/a', attach: ['vault__read'] }] },
    }).discoveryHints;
    expect(parsed?.pin).toEqual(['style/*']);
    expect(parsed?.overrides[0]).toEqual({ skill: 'ops/a', attach: ['vault__read'], detach: [] });
  });

  it.each([
    { maxToolsPerSkill: 0 },
    { maxSkillsPerTool: -1 },
    { instructionsBudget: 50 },
    { pin: [''] },
    { overrides: [{ attach: ['x__y'] }] },
    { unknown: true },
  ])('rejects %j', (bad) => {
    expect(skillsConfigSchema.safeParse({ discoveryHints: bad }).success).toBe(false);
  });
});

describe('skills.discoveryHints feature toggle', () => {
  it('is registered, default off', () => {
    const def = FEATURES.find((f) => f.key === SKILLS_DISCOVERY_HINTS);
    expect(SKILLS_DISCOVERY_HINTS).toBe('skills.discoveryHints');
    expect(def?.defaultEnabled).toBe(false);
  });
});

describe('splicedock_skill_hints_total', () => {
  it('counts by surface and skill', async () => {
    const metrics = createPrometheusMetrics();
    metrics.skillHints.inc({ surface: 'tool', skill: 'ops/a' });
    expect(await metrics.registry.metrics()).toMatch(
      /splicedock_skill_hints_total\{surface="tool",skill="ops\/a",service="splicedock"\} 1/,
    );
  });
});
