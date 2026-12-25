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
    const code = 'return await tools.call("argocd__list_applications", {});';
    const out = await createCodeModeGate(d.base)(code);
    expect(d.approve).toHaveBeenCalledWith('code_mode__execute', false);
    expect(d.hook).toHaveBeenCalledWith(JSON.stringify({ code }), 'llm_judge');
    expect(out.kind).toBe('blocked');
    const message = (out as { message: string }).message;
    expect(message).toMatch(/^Approval required: .*approval id: a1\)\.$/);
    expect(message).toContain('deletes data');
    expect(d.decision).toHaveBeenCalledWith(expect.objectContaining({ decision: 'approval_required', rule: 'llm_judge' }));
  });

  it('audits an escalation with the rule only, never the script', async () => {
    const d = deps({ judge: vi.fn(async () => ({ verdict: 'escalate' as const, reason: 'r' })) });
    await createCodeModeGate(d.base)('SECRET_SCRIPT_BODY');
    expect(d.audit).toHaveBeenCalledWith({ tool: 'code_mode__execute', decision: 'approval', rule: 'llm_judge', argv_len: 1 });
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

describe('code mode judge gate: static pre-check', () => {
  const destructive = `await tools.call('argocd__delete_application', { name: 'a' });`;

  it('never lets the model allow a script the static check cannot prove read-only', async () => {
    const d = deps(); // the judge says allow
    const out = await createCodeModeGate(d.base)(destructive);
    expect(out.kind).toBe('blocked');
    expect(d.judge).not.toHaveBeenCalled();
    expect(d.hook).toHaveBeenCalledWith(JSON.stringify({ code: destructive }), 'static_check');
    expect(d.decision).toHaveBeenCalledWith(expect.objectContaining({ decision: 'approval_required', rule: 'static_check' }));
    expect(JSON.stringify(d.decision.mock.calls)).not.toContain('argocd__delete_application');
    expect((out as { message: string }).message).toContain('not_read_only:argocd__delete_application');
  });

  it('lets a statically clean read-only script through when the model allows it', async () => {
    const d = deps();
    const out = await createCodeModeGate(d.base)(`return await tools.call('argocd__list_applications', {});`);
    expect(out.kind).toBe('proceed');
    expect(d.judge).toHaveBeenCalledOnce();
    expect(d.approve).not.toHaveBeenCalled();
  });

  it('still escalates a statically clean script when the model says escalate', async () => {
    const d = deps({ judge: vi.fn(async () => ({ verdict: 'escalate' as const, reason: 'odd' })) });
    const out = await createCodeModeGate(d.base)(`return await tools.call('argocd__list_applications', {});`);
    expect(out.kind).toBe('blocked');
    expect(d.hook).toHaveBeenCalledWith(expect.any(String), 'llm_judge');
  });

  it('escalates a script the analyzer cannot parse', async () => {
    const d = deps();
    expect((await createCodeModeGate(d.base)('await tools.call(')).kind).toBe('blocked');
    expect(d.judge).not.toHaveBeenCalled();
  });

  it('honours operator-listed read-only tools', async () => {
    const code = `return await tools.call('n8n__cluster_snapshot', {});`;
    expect((await createCodeModeGate(deps().base)(code)).kind).toBe('blocked');
    const d = deps({ config: { ...config, readOnlyTools: ['n8n__cluster_snapshot'] } });
    expect((await createCodeModeGate(d.base)(code)).kind).toBe('proceed');
  });

  it('honours the configured call limit', async () => {
    const code = Array.from({ length: 3 }, () => `await tools.call('argocd__list_applications', {});`).join('\n');
    const d = deps({ config: { ...config, maxStaticCalls: 2 } });
    expect((await createCodeModeGate(d.base)(code)).kind).toBe('blocked');
    expect((await createCodeModeGate(deps({ config: { ...config, maxStaticCalls: 3 } }).base)(code)).kind).toBe('proceed');
  });

  it('observe mode records the static result and the disagreement, and never blocks', async () => {
    const d = deps({ config: { ...config, mode: 'observe' } }); // the judge says allow
    const out = await createCodeModeGate(d.base)(destructive);
    expect(out.kind).toBe('proceed');
    expect(d.judge).toHaveBeenCalledOnce();
    expect(d.approve).not.toHaveBeenCalled();
    const rules = d.decision.mock.calls.map(([e]) => (e as { rule: string }).rule);
    expect(rules).toEqual(expect.arrayContaining(['static_check_observed', 'llm_static_disagree']));
  });

  it('observe mode records no disagreement when both agree', async () => {
    const d = deps({ config: { ...config, mode: 'observe' }, judge: vi.fn(async () => ({ verdict: 'escalate' as const, reason: 'r' })) });
    await createCodeModeGate(d.base)(destructive);
    const rules = d.decision.mock.calls.map(([e]) => (e as { rule: string }).rule);
    expect(rules).toContain('static_check_observed');
    expect(rules).not.toContain('llm_static_disagree');
  });

  it('reports static reasons, not a judge reason, on the static path', async () => {
    const d = deps();
    const message = ((await createCodeModeGate(d.base)(destructive)) as { message: string }).message;
    expect(message).toContain('static_reasons');
    expect(message).not.toContain('judge_reason');
  });

  it('blocks an unclean script when no approval service exists', async () => {
    const d = deps({ approve: undefined, settler: undefined });
    const out = await createCodeModeGate(d.base)(destructive);
    expect(out.kind).toBe('blocked');
    expect(d.judge).not.toHaveBeenCalled();
    expect(d.decision).toHaveBeenCalledWith(expect.objectContaining({ decision: 'deny', rule: 'static_check' }));
  });

  it('observe mode with a clean script and an escalating model emits only llm_judge_observed', async () => {
    const d = deps({ config: { ...config, mode: 'observe' }, judge: vi.fn(async () => ({ verdict: 'escalate' as const, reason: 'r' })) });
    await createCodeModeGate(d.base)(`return await tools.call('argocd__list_applications', {});`);
    const rules = d.decision.mock.calls.map(([e]) => (e as { rule: string }).rule);
    expect(rules).toEqual(['llm_judge_observed']);
  });

  it('does not run the static check for profiles outside the configured list', async () => {
    const d = deps({ config: { ...config, profiles: ['other'] } });
    const out = await createCodeModeGate(d.base)(destructive);
    expect(out.kind).toBe('proceed');
    expect(d.decision).not.toHaveBeenCalled();
  });
});
