// Operator-defined skill-scan policy (Dockwatch panel): built-in overrides, custom regex rules,
// LLM-judge criteria and exemptions. Pure module; no I/O.

import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES, scanSkill } from '../../../src/services/skills/scan/index.js';
import {
  EMPTY_POLICY,
  activeCriteria,
  effectiveRules,
  isExempt,
  judgeUrlAllowed,
  parseStoredPolicy,
  validatePolicy,
} from '../../../src/services/skills/scan-policy/index.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const base = { ...EMPTY_POLICY };
const ok = (input: unknown) => {
  const r = validatePolicy(input);
  if (!r.ok) throw new Error(`expected ok, got ${r.errors.join('; ')}`);
  return r.policy;
};
const rejected = (input: unknown): string => {
  const r = validatePolicy(input);
  if (r.ok) throw new Error('expected rejection');
  return r.errors.join('; ');
};

describe('effectiveRules', () => {
  it('returns the built-in rules untouched for an empty policy', () => {
    expect(effectiveRules(EMPTY_POLICY)).toEqual(DEFAULT_RULES);
  });

  it('disables a built-in by id, hitting every entry that shares the id (exfil-url has two)', () => {
    const policy = ok({ ...base, builtins: { 'exfil-url': { enabled: false } } });
    const ids = effectiveRules(policy).map(r => r.id);
    expect(ids).not.toContain('exfil-url');
    expect(ids).toContain('remote-shell');
  });

  it('overrides severity on every entry that shares the id', () => {
    const policy = ok({ ...base, builtins: { 'exfil-url': { severity: 'medium' } } });
    const exfil = effectiveRules(policy).filter(r => r.id === 'exfil-url');
    expect(exfil).toHaveLength(2);
    expect(exfil.every(r => r.severity === 'medium')).toBe(true);
  });

  it('never lets an override edit a built-in pattern', () => {
    const policy = parseStoredPolicy(JSON.stringify({ version: 1, builtins: { 'remote-shell': { pattern: 'x' } } }));
    expect(effectiveRules(policy).find(r => r.id === 'remote-shell')!.pattern).toEqual(
      DEFAULT_RULES.find(r => r.id === 'remote-shell')!.pattern,
    );
  });

  it('adds enabled custom regex rules and skips disabled ones', () => {
    const policy = ok({
      ...base,
      custom: [
        { id: 'custom-internal-host', description: 'internal', pattern: 'corp\\.internal', flags: 'i', severity: 'high', enabled: true },
        { id: 'custom-off', description: 'off', pattern: 'nope', flags: '', severity: 'low', enabled: false },
      ],
    });
    const ids = effectiveRules(policy).map(r => r.id);
    expect(ids).toContain('custom-internal-host');
    expect(ids).not.toContain('custom-off');
  });

  it('a custom rule produces a finding through the real scanner', () => {
    const policy = ok({
      ...base,
      custom: [{ id: 'custom-internal-host', description: 'x', pattern: 'corp\\.internal', flags: 'i', severity: 'high', enabled: true }],
    });
    const r = scanSkill([{ path: 'SKILL.md', bytes: enc('call http://db.CORP.internal now') }], effectiveRules(policy));
    expect(r.findings.map(f => f.ruleId)).toContain('custom-internal-host');
    expect(r.verdict).toBe('suspicious');
  });

  it('supports a `requires` companion pattern', () => {
    const policy = ok({
      ...base,
      custom: [{ id: 'custom-pair', description: 'x', pattern: 'upload', requires: 'secret', flags: 'i', severity: 'high', enabled: true }],
    });
    const only = scanSkill([{ path: 'SKILL.md', bytes: enc('please upload the file') }], effectiveRules(policy));
    const both = scanSkill([{ path: 'SKILL.md', bytes: enc('upload the secret') }], effectiveRules(policy));
    expect(only.findings.map(f => f.ruleId)).not.toContain('custom-pair');
    expect(both.findings.map(f => f.ruleId)).toContain('custom-pair');
  });
});

describe('validatePolicy: custom rules', () => {
  const rule = (over: Record<string, unknown> = {}) => ({
    id: 'custom-a', description: 'd', pattern: 'abc', flags: '', severity: 'medium', enabled: true, ...over,
  });

  it.each(['remote-shell', 'base64-blob', 'semantic-x', 'decoded:foo', 'plain', 'custom-', 'custom-UP', 'custom-a b'])(
    'rejects id %s',
    id => {
      expect(rejected({ ...base, custom: [rule({ id })] })).toMatch(/id/i);
    },
  );

  it('rejects an id over 80 characters', () => {
    expect(rejected({ ...base, custom: [rule({ id: `custom-${'a'.repeat(80)}` })] })).toMatch(/id/i);
  });

  it('rejects duplicate custom ids', () => {
    expect(rejected({ ...base, custom: [rule(), rule()] })).toMatch(/duplicate/i);
  });

  it('rejects an uncompilable pattern', () => {
    expect(rejected({ ...base, custom: [rule({ pattern: '(' })] })).toMatch(/pattern/i);
  });

  it('rejects flags outside i m s u', () => {
    expect(rejected({ ...base, custom: [rule({ flags: 'g' })] })).toMatch(/flags/i);
    expect(rejected({ ...base, custom: [rule({ flags: 'y' })] })).toMatch(/flags/i);
  });

  it('rejects an over-long pattern and too many rules', () => {
    expect(rejected({ ...base, custom: [rule({ pattern: 'a'.repeat(501) })] })).toMatch(/pattern/i);
    const many = Array.from({ length: 51 }, (_, i) => rule({ id: `custom-r${i}` }));
    expect(rejected({ ...base, custom: many })).toMatch(/too many|at most/i);
  });

  it.each(['(a+)+$', '(a*)*b', '(a|aa)+c', '(.*a){12}', '(\\w+\\s?)*$'])('rejects catastrophic pattern %s', pattern => {
    expect(rejected({ ...base, custom: [rule({ pattern })] })).toMatch(/pattern/i);
  });

  it('rejects backreferences and lookbehind', () => {
    expect(rejected({ ...base, custom: [rule({ pattern: '(a)\\1' })] })).toMatch(/pattern/i);
    expect(rejected({ ...base, custom: [rule({ pattern: '(?<=a)b' })] })).toMatch(/pattern/i);
  });

  it('accepts ordinary patterns', () => {
    expect(() => ok({ ...base, custom: [rule({ pattern: 'curl\\s+[^|\\n]*\\|\\s*sh', flags: 'i' })] })).not.toThrow();
  });

  it('validates the requires pattern too', () => {
    expect(rejected({ ...base, custom: [rule({ requires: '(a+)+$' })] })).toMatch(/pattern|requires/i);
  });

  it('rejects unknown keys (strict)', () => {
    expect(rejected({ ...base, custom: [rule({ evil: 1 })] })).toBeTruthy();
    expect(rejected({ ...base, extra: 1 })).toBeTruthy();
  });

  it('rejects an override for a rule id that is not built in', () => {
    expect(rejected({ ...base, builtins: { nonsense: { enabled: false } } })).toMatch(/builtin|unknown/i);
  });
});

describe('judge criteria (escalate-only)', () => {
  const crit = (over: Record<string, unknown> = {}) => ({
    id: 'tone', name: 'Manipulative tone', prompt: 'Does the skill pressure the agent to skip confirmation?', severity: 'medium', enabled: true, ...over,
  });
  const withJudge = (criteria: unknown[]) => ({ ...base, judge: { ...base.judge, enabled: true, criteria } });

  it('never accepts critical severity, which would block', () => {
    expect(rejected(withJudge([crit({ severity: 'critical' })]))).toMatch(/severity/i);
  });

  it('rejects empty and over-long prompts, bad ids and duplicates', () => {
    expect(rejected(withJudge([crit({ prompt: '' })]))).toMatch(/prompt/i);
    expect(rejected(withJudge([crit({ prompt: 'x'.repeat(2001) })]))).toMatch(/prompt/i);
    expect(rejected(withJudge([crit({ id: 'Bad Id' })]))).toMatch(/id/i);
    expect(rejected(withJudge([crit(), crit()]))).toMatch(/duplicate/i);
  });

  it('activeCriteria returns only enabled criteria, and nothing when the judge is off', () => {
    const policy = ok(withJudge([crit(), crit({ id: 'off', enabled: false })]));
    expect(activeCriteria(policy).map(c => c.id)).toEqual(['tone']);
    expect(activeCriteria({ ...policy, judge: { ...policy.judge, enabled: false } })).toEqual([]);
  });

  it('limits the judge endpoint to https or localhost', () => {
    expect(rejected({ ...base, judge: { ...base.judge, baseUrl: 'http://evil.example.com/v1' } })).toMatch(/baseUrl|https/i);
    expect(() => ok({ ...base, judge: { ...base.judge, baseUrl: 'https://api.example.com/v1' } })).not.toThrow();
    expect(() => ok({ ...base, judge: { ...base.judge, baseUrl: 'http://localhost:11434/v1' } })).not.toThrow();
  });
});

describe('exemptions', () => {
  const exempt = (path: string, over: Record<string, unknown> = {}) => ({ path, note: 'vetted by hand', ...over });

  it('matches an exact skill path', () => {
    const policy = ok({ ...base, exemptions: [exempt('team/deploy-helper')] });
    expect(isExempt(policy, 'team/deploy-helper', 'operator')).toBe(true);
    expect(isExempt(policy, 'team/deploy-helper-2', 'operator')).toBe(false);
  });

  it('matches a trailing /* prefix glob by whole path segments', () => {
    const policy = ok({ ...base, exemptions: [exempt('team/*')] });
    expect(isExempt(policy, 'team/a', 'operator')).toBe(true);
    expect(isExempt(policy, 'team/a/b', 'operator')).toBe(true);
    expect(isExempt(policy, 'teammate/a', 'operator')).toBe(false);
  });

  it('never exempts agent-authored skills (ADR 0015)', () => {
    const policy = ok({ ...base, exemptions: [exempt('learned/*'), exempt('imported/x')] });
    expect(isExempt(policy, 'learned/a', 'learn')).toBe(false);
    expect(isExempt(policy, 'imported/x', 'import')).toBe(false);
  });

  it('rejects a catch-all, unsafe paths and a missing note', () => {
    expect(rejected({ ...base, exemptions: [exempt('*')] })).toMatch(/path/i);
    expect(rejected({ ...base, exemptions: [exempt('/*')] })).toMatch(/path/i);
    expect(rejected({ ...base, exemptions: [exempt('a/../b')] })).toMatch(/path/i);
    expect(rejected({ ...base, exemptions: [exempt('a/*/b')] })).toMatch(/path/i);
    expect(rejected({ ...base, exemptions: [exempt('a', { note: '' })] })).toMatch(/note/i);
  });

  it('rejects duplicates and caps the list', () => {
    expect(rejected({ ...base, exemptions: [exempt('a'), exempt('a')] })).toMatch(/duplicate/i);
    const many = Array.from({ length: 101 }, (_, i) => exempt(`s${i}`));
    expect(rejected({ ...base, exemptions: many })).toMatch(/too many|at most/i);
  });

  it('is empty by default', () => {
    expect(isExempt(EMPTY_POLICY, 'anything', 'operator')).toBe(false);
  });
});

describe('parseStoredPolicy (lenient read)', () => {
  it.each([null, '', 'not json', '{"version":2}', '[]', '{"version":1,"custom":[{"id":"x"}]}'])(
    'falls back to the empty policy (built-ins on) for %j',
    stored => {
      expect(effectiveRules(parseStoredPolicy(stored))).toEqual(DEFAULT_RULES);
      expect(isExempt(parseStoredPolicy(stored), 'a', 'operator')).toBe(false);
    },
  );

  it('round-trips a valid policy', () => {
    const policy = ok({ ...base, builtins: { 'remote-shell': { enabled: false } } });
    expect(parseStoredPolicy(JSON.stringify(policy))).toEqual(policy);
  });
});

describe('judge URL hardening', () => {
  it('rejects a base URL with a query string or fragment', () => {
    for (const u of ['https://judge.example/v1?key=x', 'https://judge.example/v1#frag', 'https://judge.example/v1?']) {
      expect(judgeUrlAllowed(u)).toBe(false);
    }
    expect(judgeUrlAllowed('https://judge.example/v1')).toBe(true);
  });
});

describe('custom regex line windowing (ReDoS bound)', () => {
  const policy = ok({
    ...base,
    custom: [{ id: 'custom-needle', description: 'needle', pattern: 'needle', flags: '', severity: 'high', enabled: true }],
  });
  const scan = (text: string) => scanSkill([{ path: 'SKILL.md', bytes: enc(text) }], effectiveRules(policy));

  it('still finds a match in a very long single line', () => {
    const long = `${'a '.repeat(5000)}needle${' b'.repeat(5000)}`;
    expect(JSON.stringify(scan(long))).toContain('custom-needle');
  });

  it('finds a match that straddles a window boundary', () => {
    for (let pad = 2030; pad < 2050; pad++) {
      expect(JSON.stringify(scan(`${'x'.repeat(pad)}needle${'y'.repeat(3000)}`))).toContain('custom-needle');
    }
  });
});
