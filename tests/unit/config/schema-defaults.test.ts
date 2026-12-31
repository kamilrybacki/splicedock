import { describe, it, expect } from 'vitest';
import { splicedockConfigSchema } from '../../../src/config/schema.js';

// zod 4: `.default({})` short-circuits and skips inner defaults; `.prefault({})`
// keeps the v3 behaviour of parsing {} through the object. Guard that here.
describe('splicedockConfigSchema nested defaults', () => {
  const cfg = splicedockConfigSchema.parse({});

  it('fills server defaults from an empty config', () => {
    expect(cfg.server.port).toBe(8788);
    expect(cfg.server.require_profile_token).toBe(true);
    expect(cfg.server.admin_tokens).toEqual([]);
    expect(cfg.server.admin_session_hours).toBe(8);
  });

  it('lets a browser stay signed in for a month at most', () => {
    const hours = (n: number) => splicedockConfigSchema.safeParse({ server: { admin_session_hours: n } }).success;
    expect([1, 720].map(hours)).toEqual([true, true]);
    expect([0, 1.5, 721].map(hours)).toEqual([false, false, false]);
  });

  it('keeps binding to all interfaces unless a host is configured', () => {
    expect(cfg.server.host).toBeUndefined();
    expect(cfg.server.admin_host).toBe('0.0.0.0');
  });

  it('accepts explicit bind hosts and rejects empty ones', () => {
    const c = splicedockConfigSchema.parse({ server: { host: '127.0.0.1', admin_host: '127.0.0.1' } });
    expect(c.server.host).toBe('127.0.0.1');
    expect(c.server.admin_host).toBe('127.0.0.1');
    expect(() => splicedockConfigSchema.parse({ server: { admin_host: '' } })).toThrow();
    expect(() => splicedockConfigSchema.parse({ server: { host: '' } })).toThrow();
  });

  it('lets a config opt out of profile tokens explicitly', () => {
    expect(splicedockConfigSchema.parse({ server: { require_profile_token: false } }).server.require_profile_token).toBe(false);
  });

  it('fills deeply nested object defaults', () => {
    expect(cfg.server.breaker.window_seconds).toBe(60);
    expect(cfg.server.token_policy.max_ttl_seconds).toBe(2592000);
    expect(cfg.server.vault.fail_closed_auth).toBe(true);
    expect(cfg.server.vault.fail_closed_destructive).toBe(true);
  });

  it('rejects the removed server.shadow section', () => {
    const r = splicedockConfigSchema.safeParse({ server: { shadow: { enabled: true } } });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain("'server.shadow' removed in 7.2.0");
  });

  it('rejects the removed strong_default_tools key, pointing at require_strong', () => {
    const r = splicedockConfigSchema.safeParse({ server: { consent: { strong_default_tools: ['a'] } } });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain('require_strong');
  });

  it('rejects the removed broker block', () => {
    const r = splicedockConfigSchema.safeParse({ broker: { repo_delete: { enabled: false } } });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain('broker');
  });

  it('defaults policy_defaults to empty', () => {
    expect(cfg.policy_defaults).toEqual({});
  });

  it('keeps profiles as a string-keyed record', () => {
    expect(cfg.profiles).toEqual({});
  });
});
