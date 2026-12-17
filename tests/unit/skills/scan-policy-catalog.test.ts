import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES } from '../../../src/services/skills/scan/index.js';
import { BUILTIN_CATALOG, FIXED_CHECKS } from '../../../src/services/skills/scan-policy/catalog.js';

describe('built-in rule catalog', () => {
  it('describes every shipped rule id exactly once, with the shipped severity', () => {
    const ids = [...new Set(DEFAULT_RULES.map((r) => r.id))];
    expect(BUILTIN_CATALOG.map((c) => c.id).sort()).toEqual([...ids].sort());
    for (const entry of BUILTIN_CATALOG) {
      const rules = DEFAULT_RULES.filter((r) => r.id === entry.id);
      expect(rules.every((r) => r.severity === entry.severity)).toBe(true);
      expect(entry.description.length).toBeGreaterThan(10);
    }
  });

  it('lists the always-on checks that no policy can change', () => {
    expect(FIXED_CHECKS.map((c) => c.id)).toEqual(expect.arrayContaining(['lifecycle-script', 'broad-allowed-tools', 'archive-file', 'binary-file', 'scan-error']));
  });
});
