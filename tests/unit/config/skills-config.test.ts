import { describe, it, expect } from 'vitest';
import { splicedockConfigSchema, profileSchema } from '../../../src/config/schema.js';
import { validateConfig } from '../../../src/config/loader.js';
import { builtinCliProfiles } from '../../helpers/cli-profiles.js';

describe('top-level skills config', () => {
  it('fills the skills defaults when the section is absent', () => {
    const cfg = splicedockConfigSchema.parse({});
    expect(cfg.skills).toEqual({
      enabled: false,
      dirs: [],
      maxFiles: 512,
      maxTotalBytes: 16_777_216,
      ttlMs: 300_000,
      maxResponseBytes: 1_048_576,
      upstreams: false,
      scan: { enabled: true, onSuspicious: 'review', semantic: false },
      upload: { enabled: false },
      import: {},
      learn: {},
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
        upstreams: false,
      },
    });
    expect(cfg.skills).toEqual({
      enabled: true,
      dirs: ['/srv/splicedock/skills'],
      maxFiles: 10,
      maxTotalBytes: 2048,
      ttlMs: 1000,
      maxResponseBytes: 1_048_576,
      upstreams: false,
      scan: { enabled: true, onSuspicious: 'review', semantic: false },
      upload: { enabled: false },
      import: {},
      learn: {},
    });
  });

  it('accepts a positive integer maxResponseBytes and rejects anything else', () => {
    expect(splicedockConfigSchema.parse({ skills: { maxResponseBytes: 4096 } }).skills.maxResponseBytes).toBe(4096);
    for (const bad of [0, -1, 1.5, '1024']) {
      expect(splicedockConfigSchema.safeParse({ skills: { maxResponseBytes: bad } }).success).toBe(false);
    }
  });

  it('rejects an empty dir entry', () => {
    expect(splicedockConfigSchema.safeParse({ skills: { dirs: [''] } }).success).toBe(false);
  });

  it('defaults upstreams to off', () => {
    expect(splicedockConfigSchema.parse({}).skills.upstreams).toBe(false);
  });

  it('accepts upstreams: true to opt into every upstream', () => {
    expect(splicedockConfigSchema.parse({ skills: { upstreams: true } }).skills.upstreams).toBe(true);
  });

  it('accepts a list of named upstreams', () => {
    expect(splicedockConfigSchema.parse({ skills: { upstreams: ['alpha', 'beta'] } }).skills.upstreams).toEqual([
      'alpha',
      'beta',
    ]);
  });

  it('rejects an empty upstream name', () => {
    expect(splicedockConfigSchema.safeParse({ skills: { upstreams: [''] } }).success).toBe(false);
  });

  it('rejects upstreams that are neither a boolean nor a string list', () => {
    expect(splicedockConfigSchema.safeParse({ skills: { upstreams: 'all' } }).success).toBe(false);
  });
});

describe('skills.scan config', () => {
  it('defaults to an enabled review policy', () => {
    expect(splicedockConfigSchema.parse({}).skills.scan).toEqual({ enabled: true, onSuspicious: 'review', semantic: false });
  });

  it('fills scan defaults when the scan section is partial', () => {
    expect(splicedockConfigSchema.parse({ skills: { scan: { enabled: false } } }).skills.scan).toEqual({
      enabled: false,
      onSuspicious: 'review',
      semantic: false,
    });
  });

  it('accepts onSuspicious: reject', () => {
    expect(splicedockConfigSchema.parse({ skills: { scan: { onSuspicious: 'reject' } } }).skills.scan).toEqual({
      enabled: true,
      onSuspicious: 'reject',
      semantic: false,
    });
  });

  it('rejects an unknown onSuspicious policy', () => {
    expect(splicedockConfigSchema.safeParse({ skills: { scan: { onSuspicious: 'allow' } } }).success).toBe(false);
  });

  it('accepts scan.semantic and rejects a non-boolean value', () => {
    expect(splicedockConfigSchema.parse({ skills: { scan: { semantic: true } } }).skills.scan.semantic).toBe(true);
    expect(splicedockConfigSchema.safeParse({ skills: { scan: { semantic: 'yes' } } }).success).toBe(false);
  });

  it('rejects a non-boolean scan.enabled', () => {
    expect(splicedockConfigSchema.safeParse({ skills: { scan: { enabled: 'yes' } } }).success).toBe(false);
  });

  it('rejects unknown scan keys', () => {
    expect(splicedockConfigSchema.safeParse({ skills: { scan: { onSuspicious: 'review', strict: true } } }).success).toBe(false);
  });
});

describe('profile skills', () => {
  it('accepts a list of minimatch globs on the skill path', () => {
    const profile = profileSchema.parse({ tools: ['*'], skills: ['acme/**', 'refunds'] });
    expect(profile.skills).toEqual(['acme/**', 'refunds']);
  });

  it('gives a profile without skills an explicit empty list through validateConfig', () => {
    const cfg = validateConfig({ profiles: { ops: { tools: ['*'] } } }, {}, builtinCliProfiles);
    expect(cfg.profiles.ops?.skills).toEqual([]);
  });

  it('preserves configured profile skills through validateConfig', () => {
    const cfg = validateConfig({ profiles: { ops: { tools: ['*'], skills: ['acme/**'] } } }, {}, builtinCliProfiles);
    expect(cfg.profiles.ops?.skills).toEqual(['acme/**']);
  });

  describe('upload', () => {
    it('is off by default', () => {
      expect(splicedockConfigSchema.parse({}).skills.upload).toEqual({ enabled: false });
    });

    it('accepts enabled upload with an explicit dir that is one of dirs', () => {
      const cfg = splicedockConfigSchema.parse({
        skills: { dirs: ['/a', '/b'], upload: { enabled: true, dir: '/b' } },
      });
      expect(cfg.skills.upload).toEqual({ enabled: true, dir: '/b' });
    });

    it('accepts enabled upload without dir (defaults to the first of dirs at wiring time)', () => {
      const cfg = splicedockConfigSchema.parse({ skills: { dirs: ['/a'], upload: { enabled: true } } });
      expect(cfg.skills.upload.enabled).toBe(true);
    });

    it('rejects an upload dir that is not one of dirs', () => {
      const r = splicedockConfigSchema.safeParse({
        skills: { dirs: ['/a'], upload: { enabled: true, dir: '/elsewhere' } },
      });
      expect(r.success).toBe(false);
    });

    it('rejects enabled upload with empty dirs', () => {
      expect(splicedockConfigSchema.safeParse({ skills: { upload: { enabled: true } } }).success).toBe(false);
    });

    it('rejects enabled upload when the scanner is disabled, naming the setting', () => {
      const r = splicedockConfigSchema.safeParse({
        skills: { dirs: ['/a'], scan: { enabled: false }, upload: { enabled: true } },
      });
      expect(r.success).toBe(false);
      if (!r.success) {
        const issue = r.error.issues.find((i) => i.path.join('.') === 'skills.upload.enabled');
        expect(issue?.message).toContain('skills.scan.enabled');
      }
    });

    it('reports both problems when upload is enabled with no dirs and scan off', () => {
      const r = splicedockConfigSchema.safeParse({
        skills: { scan: { enabled: false }, upload: { enabled: true } },
      });
      expect(r.success).toBe(false);
      if (!r.success) expect(r.error.issues.length).toBeGreaterThanOrEqual(2);
    });

    it('accepts scan disabled while upload is disabled', () => {
      expect(
        splicedockConfigSchema.safeParse({ skills: { dirs: ['/a'], scan: { enabled: false } } }).success,
      ).toBe(true);
    });

    it('rejects unknown upload keys', () => {
      expect(
        splicedockConfigSchema.safeParse({ skills: { dirs: ['/a'], upload: { enabled: true, mode: 0o777 } } })
          .success,
      ).toBe(false);
    });

    it('does not validate dir when upload is disabled', () => {
      expect(
        splicedockConfigSchema.safeParse({ skills: { dirs: ['/a'], upload: { enabled: false, dir: '/x' } } })
          .success,
      ).toBe(true);
    });
  });
});
