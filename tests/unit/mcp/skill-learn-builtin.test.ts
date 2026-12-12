// ADR 0015 slice 2: the skill__learn builtin tool. It is the Zod boundary and
// the caller-identity gate; the use case itself is covered in
// tests/unit/skills/learn.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runWithCaller } from '../../../src/common/request/context.js';
import {
  builtinTool,
  listedBuiltinTools,
  type BuiltinProfileAccess,
} from '../../../src/services/mcp/adapters/express/tools/builtin.js';
import {
  SKILL_LEARN_TOOL,
  registerSkillLearnTool,
} from '../../../src/services/mcp/adapters/express/tools/skill-learn-builtin.js';
import type { LearnResult, SkillLearner } from '../../../src/services/skills/learn.js';

const access = (skillLearn: boolean): BuiltinProfileAccess => ({
  isToolAllowed: () => true,
  hasSkills: true,
  skillImport: false,
  skillLearn,
});

const OK: LearnResult = {
  ok: true,
  name: 'note',
  digest: 'sha256:abc',
  verdict: 'clean',
  state: 'pending_review',
  review: 'requested',
  flags: [],
};

type StubLearner = SkillLearner & { learn: ReturnType<typeof vi.fn>; refuse: ReturnType<typeof vi.fn> };

const REFUSED: LearnResult = { ok: false, code: 'invalid_input', message: 'refused' };

function stubLearner(result: LearnResult = OK): StubLearner {
  return { learn: vi.fn(async () => result), refuse: vi.fn(() => REFUSED) };
}

const VALID = { name: 'note', description: 'A note', body: '# Steps\nDo it.\n' };

function call(args: Record<string, unknown>, authenticated = true) {
  const tool = builtinTool(SKILL_LEARN_TOOL);
  if (!tool) throw new Error('tool not registered');
  return runWithCaller({ profile: 'agent-a', tokenId: 'tok-a', authenticated }, () => tool.call(args, {}));
}

const textOf = (result: { content: Array<{ type: string; text?: string }> }): string => result.content[0]?.text ?? '';

afterEach(() => registerSkillLearnTool(undefined));

describe('skill__learn availability', () => {
  it('is not registered without a learner', () => {
    registerSkillLearnTool(undefined);
    expect(builtinTool(SKILL_LEARN_TOOL)).toBeUndefined();
  });

  it('is listed only for profiles whose skillLearn flag is on', () => {
    registerSkillLearnTool(stubLearner());
    expect(listedBuiltinTools('tail', access(false)).map((def) => def.name)).not.toContain(SKILL_LEARN_TOOL);
    expect(listedBuiltinTools('tail', access(true)).map((def) => def.name)).toContain(SKILL_LEARN_TOOL);
  });

  it('is not made available by a tools: allowance or hasSkills alone', () => {
    registerSkillLearnTool(stubLearner());
    expect(builtinTool(SKILL_LEARN_TOOL)?.availableFor(access(false))).toBe(false);
  });

  it('accepts no source_url or any other unknown property', async () => {
    const learner = stubLearner();
    registerSkillLearnTool(learner);
    const result = await call({ ...VALID, source_url: 'https://example.com/x' });
    expect(result.isError).toBe(true);
    expect(learner.learn).not.toHaveBeenCalled();
    expect(JSON.stringify(builtinTool(SKILL_LEARN_TOOL)?.def.inputSchema)).not.toContain('source_url');
  });
});

describe('skill__learn calls', () => {
  it('passes the verified caller and the draft to the learner', async () => {
    const learner = stubLearner();
    registerSkillLearnTool(learner);
    const result = await call({ ...VALID, files: [{ path: 'ref.md', content: 'x' }] });
    expect(result.isError).toBeFalsy();
    expect(learner.learn).toHaveBeenCalledWith(
      { profile: 'agent-a', tokenId: 'tok-a' },
      { ...VALID, files: [{ path: 'ref.md', content: 'x' }] },
    );
    expect(JSON.parse(textOf(result))).toMatchObject({ name: 'note', state: 'pending_review', review: 'requested' });
  });

  it('refuses an unauthenticated caller before the learner runs', async () => {
    const learner = stubLearner();
    registerSkillLearnTool(learner);
    const result = await call(VALID, false);
    expect(result.isError).toBe(true);
    expect(learner.learn).not.toHaveBeenCalled();
  });

  it('refuses a call with no caller context', async () => {
    const learner = stubLearner();
    registerSkillLearnTool(learner);
    const result = await builtinTool(SKILL_LEARN_TOOL)!.call(VALID, {});
    expect(result.isError).toBe(true);
    expect(learner.learn).not.toHaveBeenCalled();
  });

  it.each([
    ['missing body', { name: 'note', description: 'd' }],
    ['non-string name', { ...VALID, name: 7 }],
    ['too many files', { ...VALID, files: Array.from({ length: 10 }, (_, i) => ({ path: `f${i}.md`, content: 'x' })) }],
    ['file without content', { ...VALID, files: [{ path: 'a.md' }] }],
    ['oversized body', { ...VALID, body: 'a'.repeat(70_000) }],
  ])('rejects %s at the boundary', async (_label, args) => {
    const learner = stubLearner();
    registerSkillLearnTool(learner);
    const result = await call(args);
    expect(result.isError).toBe(true);
    expect(learner.learn).not.toHaveBeenCalled();
  });

  it('charges and audits an authenticated boundary rejection through the learner', async () => {
    const learner = stubLearner();
    registerSkillLearnTool(learner);
    const result = await call({ name: 'note', description: 'd' });
    expect(result.isError).toBe(true);
    expect(learner.refuse).toHaveBeenCalledTimes(1);
    expect(learner.refuse).toHaveBeenCalledWith(
      { profile: expect.any(String), tokenId: expect.any(String) },
      'note',
      expect.stringContaining('body'),
    );
  });

  it('answers a boundary rejection that hit the call limit with 429', async () => {
    const learner = stubLearner();
    learner.refuse.mockReturnValue({ ok: false, code: 'quota_exceeded', message: 'too many', quota: 'rate_limited' });
    registerSkillLearnTool(learner);
    const result = await call({ name: 'note' });
    expect(JSON.parse(textOf(result))).toMatchObject({ error: 'quota_exceeded', status: 429, quota: 'rate_limited' });
  });

  it('does not charge an unauthenticated caller for a malformed call', async () => {
    const learner = stubLearner();
    registerSkillLearnTool(learner);
    await call({ name: 'note' }, false);
    expect(learner.refuse).not.toHaveBeenCalled();
  });

  it('reports a refusal as an error with its code, rule and line but no content', async () => {
    registerSkillLearnTool(
      stubLearner({
        ok: false,
        code: 'secret_rejected',
        message: 'the draft contains a credential-shaped value',
        findings: [{ ruleId: 'aws-access-key', file: 'SKILL.md', line: 3 }],
      }),
    );
    const result = await call(VALID);
    expect(result.isError).toBe(true);
    expect(JSON.parse(textOf(result))).toEqual({
      error: 'secret_rejected',
      message: 'the draft contains a credential-shaped value',
      findings: [{ ruleId: 'aws-access-key', file: 'SKILL.md', line: 3 }],
    });
  });

  it('maps a quota refusal to quota_exceeded with HTTP status 429 in the body', async () => {
    registerSkillLearnTool(stubLearner({ ok: false, code: 'quota_exceeded', message: 'slow down', quota: 'rate_limited' }));
    const result = await call(VALID);
    expect(result.isError).toBe(true);
    expect(JSON.parse(textOf(result))).toMatchObject({ error: 'quota_exceeded', status: 429, quota: 'rate_limited' });
  });

  it('does not leak a thrown error message', async () => {
    registerSkillLearnTool({ ...stubLearner(), learn: vi.fn(async () => { throw new Error('/secret/path boom'); }) });
    const result = await call(VALID);
    expect(result.isError).toBe(true);
    expect(textOf(result)).not.toContain('/secret/path');
  });
});
