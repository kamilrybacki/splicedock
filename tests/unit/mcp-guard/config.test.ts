import { describe, expect, it } from 'vitest';
import { splicedockConfigSchema } from '../../../src/config/schema.js';

describe('mcp_guard config', () => {
  it('defaults the indicator gate off', () => {
    const c = splicedockConfigSchema.parse({});
    expect(c.mcp_guard.indicator_sources).toEqual([]);
    expect(c.mcp_guard.indicator_max_age_ms).toBe(86_400_000);
  });
  it('accepts sources and rejects empty names', () => {
    expect(splicedockConfigSchema.parse({ mcp_guard: { indicator_sources: ['urlhaus'] } }).mcp_guard.indicator_sources).toEqual(['urlhaus']);
    expect(() => splicedockConfigSchema.parse({ mcp_guard: { indicator_sources: [''] } })).toThrow();
  });
  it('rejects a non-https urlhaus base_url (the Auth-Key must not travel in clear)', () => {
    const parse = (base_url: string) => splicedockConfigSchema.parse({ mcp_guard: { feeds: [{ type: 'urlhaus', base_url }] } });
    expect(() => parse('http://urlhaus.example')).toThrow(/https/);
    expect(parse('https://urlhaus.example').mcp_guard.feeds[0]).toMatchObject({ type: 'urlhaus', base_url: 'https://urlhaus.example' });
  });
  it('rejects more than one urlhaus feed entry (they would share one credential)', () => {
    const feeds = [{ type: 'urlhaus' }, { type: 'urlhaus', base_url: 'https://mirror.example' }];
    expect(() => splicedockConfigSchema.parse({ mcp_guard: { feeds } })).toThrow(/urlhaus/);
    expect(splicedockConfigSchema.parse({ mcp_guard: { feeds: [{ type: 'urlhaus' }, { type: 'certpl' }] } }).mcp_guard.feeds).toHaveLength(2);
  });
  it.each(['certpl', 'threatcafe'])('rejects duplicate %s feed entries (they share one source, timer and kick slot)', (type) => {
    const entry = type === 'threatcafe'
      ? { type, public_key_pem: 'pem', key_id: 'k1' }
      : { type };
    const feeds = [entry, { ...entry, base_url: 'https://mirror.example' }];
    expect(() => splicedockConfigSchema.parse({ mcp_guard: { feeds } })).toThrow(new RegExp(type));
    expect(splicedockConfigSchema.parse({ mcp_guard: { feeds: [entry] } }).mcp_guard.feeds).toHaveLength(1);
  });
});
