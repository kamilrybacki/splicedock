import { describe, it, expect } from 'vitest';
import { splicedockConfigSchema, profileSchema } from '../../../src/config/schema.js';
import { validateConfig } from '../../../src/config/loader.js';

describe('top-level skills config', () => {
  it('fills the skills defaults when the section is absent', () => {
    const cfg = splicedockConfigSchema.parse({});
    expect(cfg.skills).toEqual({
      enabled: false,
      dirs: [],
      maxFiles: 512,
      maxTotalBytes: 16_777_216,
      ttlMs: 300_000,
    });
  });

  it('accepts explicit skills settings', () => {
    const cfg = splicedockConfigSchema.parse({
      skills: {
        enabled: true,
        dirs: ['/srv/splicedock/skills'],
        maxFiles: 10,
        maxTotalBytes: 2048,
        ttlMs: 1000,
      },
    });
    expect(cfg.skills).toEqual({
      enabled: true,
      dirs: ['/srv/splicedock/skills'],
      maxFiles: 10,
      maxTotalBytes: 2048,
      ttlMs: 1000,
    });
  });

  it('rejects an empty dir entry', () => {
    expect(splicedockConfigSchema.safeParse({ skills: { dirs: [''] } }).success).toBe(false);
  });
});

describe('profile skills', () => {
  it('accepts a list of minimatch globs on the skill path', () => {
    const profile = profileSchema.parse({ tools: ['*'], skills: ['acme/**', 'refunds'] });
    expect(profile.skills).toEqual(['acme/**', 'refunds']);
  });

  it('gives a profile without skills an explicit empty list through validateConfig', () => {
    const cfg = validateConfig({ profiles: { ops: { tools: ['*'] } } }, {});
    expect(cfg.profiles.ops?.skills).toEqual([]);
  });

  it('preserves configured profile skills through validateConfig', () => {
    const cfg = validateConfig({ profiles: { ops: { tools: ['*'], skills: ['acme/**'] } } }, {});
    expect(cfg.profiles.ops?.skills).toEqual(['acme/**']);
  });
});
