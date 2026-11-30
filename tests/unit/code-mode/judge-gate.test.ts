import { describe, expect, it, vi } from 'vitest';
import { createCodeModeGate, type CodeModeGateDeps } from '../../../src/services/code-mode/judge-gate.js';
import type { JudgeConfig } from '../../../src/services/code-mode/judge.js';

const config: JudgeConfig = { mode: 'enforce', baseUrl: 'https://x/v1', model: 'm', apiKey: undefined, timeoutMs: 1000, maxScriptChars: 1000, profiles: undefined };

function deps(over: Partial<CodeModeGateDeps> = {}) {
  const hook = vi.fn(async () => ({ approved: false as const, id: 'a1', expires_at: Date.now() + 60_000 }));
  const approve = vi.fn(() => hook);
  const settler = { finalize: vi.fn(async () => true), release: vi.fn(async () => undefined), executionResult: vi.fn(async () => undefined) };
  const audit = vi.fn();
  const decision = vi.fn();
  const judge = vi.fn(async () => ({ verdict: 'allow' as const, reason: 'read only' }));
  const base: CodeModeGateDeps = { config, judge, approve, settler, audit, decision, profile: () => 'p', now: () => Date.now(), ...over };
  return { base, hook, approve, settler, audit, decision, judge };
}

describe('code mode judge gate', () => {
  it('lets an allowed script through without touching approvals', async () => {
    const d = deps();
    const out = await createCodeModeGate(d.base)('return 1;');
    expect(out.kind).toBe('proceed');
    expect(d.approve).not.toHaveBeenCalled();
    expect(d.decision).toHaveBeenCalledWith({ tool: 'code_mode__execute', profile: 'p', decision: 'allow', rule: 'llm_judge' });
  });

  it('escalates to a human approval bound to the exact script', async () => {
    const d = deps({ judge: vi.fn(async () => ({ verdict: 'escalate' as const, reason: 'deletes data' })) });
    const out = await createCodeModeGate(d.base)('return await tools.call("x", {});');
    expect(d.approve).toHaveBeenCalledWith('code_mode__execute', false);
    expect(d.hook).toHaveBeenCalledWith(JSON.stringify({ code: 'return await tools.call("x", {});' }), 'llm_judge');
    expect(out.kind).toBe('blocked');
    const message = (out as { message: string }).message;
    expect(message).toMatch(/^Approval required: .*approval id: a1\)\.$/);
    expect(message).toContain('deletes data');
    expect(d.decision).toHaveBeenCalledWith(expect.objectContaining({ decision: 'approval_required', rule: 'llm_judge' }));
  });

  it('audits an escalation with the rule only, never the script', async () => {
    const d = deps({ judge: vi.fn(async () => ({ verdict: 'escalate' as const, reason: 'r' })) });
    await createCodeModeGate(d.base)('SECRET_SCRIPT_BODY');
    expect(d.audit).toHaveBeenCalledWith({ tool: 'code_mode__execute', decision: 'deny', rule: 'llm_judge', argv_len: 1 });
    expect(JSON.stringify(d.audit.mock.calls)).not.toContain('SECRET_SCRIPT_BODY');
  });

  it('proceeds on an approved reservation and settles it', async () => {
    const d = deps({
      judge: vi.fn(async () => ({ verdict: 'escalate' as const, reason: 'r' })),
      approve: vi.fn(() => vi.fn(async () => ({ approved: true as const, id: 'a2' }))),
    });
    const out = await createCodeModeGate(d.base)('x');
    expect(out.kind).toBe('proceed');
    if (out.kind !== 'proceed') return;
    await out.settle.dispatched();
    await out.settle.result(true);
    expect(d.settler.finalize).toHaveBeenCalledWith('a2');
    expect(d.settler.executionResult).toHaveBeenCalledWith('a2', true);
    expect(d.decision).toHaveBeenCalledWith(expect.objectContaining({ decision: 'approved' }));
  });

  it('blocks when no approval can be created (no profile token)', async () => {
    const d = deps({
      judge: vi.fn(async () => ({ verdict: 'escalate' as const, reason: 'r' })),
      approve: vi.fn(() => vi.fn(async () => ({ approved: false as const, refused: 'approval_requires_profile_token' as const }))),
    });
    const out = await createCodeModeGate(d.base)('x');
    expect(out).toEqual({ kind: 'blocked', message: 'Code Mode script needs human review, but no approval can be requested without a profile token' });
  });

  it('blocks instead of allowing when there is no approval service', async () => {
    const d = deps({ judge: vi.fn(async () => ({ verdict: 'escalate' as const, reason: 'r' })), approve: undefined, settler: undefined });
    expect((await createCodeModeGate(d.base)('x')).kind).toBe('blocked');
  });

  it('observe mode records the verdict but never blocks', async () => {
    const d = deps({ config: { ...config, mode: 'observe' }, judge: vi.fn(async () => ({ verdict: 'escalate' as const, reason: 'r' })) });
    const out = await createCodeModeGate(d.base)('x');
    expect(out.kind).toBe('proceed');
    expect(d.approve).not.toHaveBeenCalled();
    expect(d.decision).toHaveBeenCalledWith(expect.objectContaining({ decision: 'approval_required', rule: 'llm_judge_observed' }));
  });

  it('skips profiles outside the configured list', async () => {
    const d = deps({ config: { ...config, profiles: ['other'] } });
    const out = await createCodeModeGate(d.base)('x');
    expect(out.kind).toBe('proceed');
    expect(d.judge).not.toHaveBeenCalled();
  });

  it('judges profiles inside the list', async () => {
    const d = deps({ config: { ...config, profiles: ['p'] } });
    await createCodeModeGate(d.base)('x');
    expect(d.judge).toHaveBeenCalledOnce();
  });

  it('a judge that throws escalates rather than allows', async () => {
    const d = deps({ judge: vi.fn(async () => { throw new Error('bug'); }) });
    expect((await createCodeModeGate(d.base)('x')).kind).toBe('blocked');
  });
});
