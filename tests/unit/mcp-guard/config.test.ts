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
});
