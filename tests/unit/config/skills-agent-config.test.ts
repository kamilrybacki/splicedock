// ADR 0015 slice 1: config for agent-authored skills. Two profile flags
// (`skill_import`, `skill_learn`, default off) and two roots
// (`skills.import.dir`, `skills.learn.dir`). No tool is registered yet.

import { describe, expect, it } from 'vitest';
import { profileSchema, splicedockConfigSchema } from '../../../src/config/schema.js';
import { validateConfig } from '../../../src/config/loader.js';
import { builtinCliProfiles } from '../../helpers/cli-profiles.js';

const parse = (skills: Record<string, unknown>) => splicedockConfigSchema.safeParse({ skills });

function messages(result: ReturnType<typeof parse>): string[] {
  return result.success ? [] : result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
}

describe('profile flags', () => {
  it('default skill_import and skill_learn to false', () => {
    const profile = profileSchema.parse({ tools: ['*'] });
    expect(profile.skill_import).toBe(false);
    expect(profile.skill_learn).toBe(false);
  });

  it('accepts explicit booleans and rejects other types', () => {
    expect(profileSchema.parse({ tools: ['*'], skill_import: true, skill_learn: true })).toMatchObject({
      skill_import: true,
      skill_learn: true,
    });
    expect(profileSchema.safeParse({ tools: ['*'], skill_import: 'yes' }).success).toBe(false);
  });
});

describe('skills.import / skills.learn', () => {
  it('default to empty objects (no dir)', () => {
    const cfg = splicedockConfigSchema.parse({});
    expect(cfg.skills.import).toEqual({});
    expect(cfg.skills.learn).toEqual({});
  });

  it('accept a dir that is one of skills.dirs', () => {
    const r = parse({ dirs: ['/ops', '/imp', '/lrn'], import: { dir: '/imp' }, learn: { dir: '/lrn' } });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.skills.import).toEqual({ dir: '/imp' });
      expect(r.data.skills.learn).toEqual({ dir: '/lrn' });
    }
  });

  it('reject unknown keys and empty dirs', () => {
    expect(parse({ dirs: ['/a'], import: { dir: '/a', extra: 1 } }).success).toBe(false);
    expect(parse({ dirs: ['/a'], learn: { dir: '' } }).success).toBe(false);
  });

  it('reject an import dir that is not one of skills.dirs', () => {
    const r = parse({ dirs: ['/ops'], import: { dir: '/elsewhere' } });
    expect(r.success).toBe(false);
    expect(messages(r).join('\n')).toContain('skills.import.dir must be one of skills.dirs');
  });

  it('reject a learn dir that is not one of skills.dirs', () => {
    const r = parse({ dirs: ['/ops'], learn: { dir: '/elsewhere' } });
    expect(r.success).toBe(false);
    expect(messages(r).join('\n')).toContain('skills.learn.dir must be one of skills.dirs');
  });

  it('reject the same dir for import and learn', () => {
    const r = parse({ dirs: ['/a'], import: { dir: '/a' }, learn: { dir: '/a' } });
    expect(r.success).toBe(false);
    expect(messages(r).join('\n')).toContain('skills.import.dir and skills.learn.dir must differ');
  });

  it('reject either dir when the scanner is disabled', () => {
    for (const key of ['import', 'learn']) {
      const r = parse({ dirs: ['/a'], scan: { enabled: false }, [key]: { dir: '/a' } });
      expect(r.success).toBe(false);
      expect(messages(r).join('\n')).toContain('skills.scan.enabled');
    }
  });

  it('accept a disabled scanner while neither dir is set', () => {
    expect(parse({ dirs: ['/a'], scan: { enabled: false } }).success).toBe(true);
  });

  it('report every violated rule at once', () => {
    const r = parse({ dirs: ['/a'], scan: { enabled: false }, import: { dir: '/x' }, learn: { dir: '/x' } });
    expect(r.success).toBe(false);
    expect(messages(r).length).toBeGreaterThanOrEqual(3);
  });
});

describe('loader fail-closed profile check', () => {
  const base = { skills: { enabled: true, dirs: ['/ops', '/imp', '/lrn'] } };

  it('rejects a profile with skill_import when skills.import.dir is unset', () => {
    expect(() => validateConfig({ ...base, profiles: { agent: { tools: ['*'], skill_import: true } } }, {}, builtinCliProfiles))
      .toThrow(/profiles\.agent\.skill_import.*skills\.import\.dir/s);
  });

  it('rejects a profile with skill_learn when skills.learn.dir is unset', () => {
    expect(() => validateConfig({ ...base, profiles: { agent: { tools: ['*'], skill_learn: true } } }, {}, builtinCliProfiles))
      .toThrow(/profiles\.agent\.skill_learn.*skills\.learn\.dir/s);
  });

  it('accepts the flags once the matching dir is configured', () => {
    const cfg = validateConfig(
      {
        skills: { ...base.skills, import: { dir: '/imp' }, learn: { dir: '/lrn' } },
        profiles: { agent: { tools: ['*'], skill_import: true, skill_learn: true } },
      },
      {},
      builtinCliProfiles,
    );
    expect(cfg.profiles.agent).toMatchObject({ skill_import: true, skill_learn: true });
  });

  it('does not require dirs for profiles that leave the flags off', () => {
    const cfg = validateConfig({ ...base, profiles: { ops: { tools: ['*'] } } }, {}, builtinCliProfiles);
    expect(cfg.profiles.ops).toMatchObject({ skill_import: false, skill_learn: false });
  });
});
