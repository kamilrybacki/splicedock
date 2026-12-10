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
      upstreams: false,
      scan: { enabled: true, onSuspicious: 'review' },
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
      upstreams: false,
      scan: { enabled: true, onSuspicious: 'review' },
    });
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
    expect(splicedockConfigSchema.parse({}).skills.scan).toEqual({ enabled: true, onSuspicious: 'review' });
  });

  it('fills scan defaults when the scan section is partial', () => {
    expect(splicedockConfigSchema.parse({ skills: { scan: { enabled: false } } }).skills.scan).toEqual({
      enabled: false,
      onSuspicious: 'review',
    });
  });

  it('accepts onSuspicious: reject', () => {
    expect(splicedockConfigSchema.parse({ skills: { scan: { onSuspicious: 'reject' } } }).skills.scan).toEqual({
      enabled: true,
      onSuspicious: 'reject',
    });
  });

  it('rejects an unknown onSuspicious policy', () => {
    expect(splicedockConfigSchema.safeParse({ skills: { scan: { onSuspicious: 'allow' } } }).success).toBe(false);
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
    const cfg = validateConfig({ profiles: { ops: { tools: ['*'] } } }, {});
    expect(cfg.profiles.ops?.skills).toEqual([]);
  });

  it('preserves configured profile skills through validateConfig', () => {
    const cfg = validateConfig({ profiles: { ops: { tools: ['*'], skills: ['acme/**'] } } }, {});
    expect(cfg.profiles.ops?.skills).toEqual(['acme/**']);
  });
});
