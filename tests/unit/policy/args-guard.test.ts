import { describe, it, expect, vi } from 'vitest';
import { createArgsGuard, type ArgsGuardDeps } from '../../../src/services/policy/args/guard.js';
import type { ArgsPolicyConfig } from '../../../src/services/policy/args/schema.js';

const policy: ArgsPolicyConfig = {
  rules: [
    { name: 'big', when: { path: 'amount', gt: 100 }, action: 'approval' },
    { name: 'secret', when: { path: 'body', regex: 'password' }, action: 'deny' },
  ],
} as ArgsPolicyConfig;

function deps(over: Partial<ArgsGuardDeps> = {}) {
  const audit = vi.fn();
  const metrics = vi.fn();
  const decision = vi.fn();
  const settler = { finalize: vi.fn(async () => true), release: vi.fn(async () => undefined), executionResult: vi.fn(async () => undefined) };
  const approve = vi.fn(() => vi.fn(async () => ({ approved: false as const, id: 'a1', expires_at: Date.now() + 60_000 })));
  const base: ArgsGuardDeps = { profile: () => 'p', audit, metrics, decision, approve, settler, now: () => Date.now(), ...over };
  return { base, audit, metrics, decision, settler, approve };
}

describe('args guard', () => {
  it('allows when nothing matches and does not audit', async () => {
    const d = deps();
    const out = await createArgsGuard(d.base)({ tool: 't', policy, args: { amount: 5 } });
    expect(out.kind).toBe('proceed');
    expect(d.audit).not.toHaveBeenCalled();
  });

  it('denies with a structured message and audits only the rule', async () => {
    const d = deps();
    const out = await createArgsGuard(d.base)({ tool: 't', policy, args: { body: 'my password', amount: 500 } });
    expect(out).toEqual({ kind: 'blocked', message: 'Denied by policy.args_policy.secret' });
    expect(d.audit).toHaveBeenCalledWith({ tool: 't', decision: 'deny', rule: 'args_policy.secret', argv_len: 2 });
    expect(JSON.stringify(d.audit.mock.calls)).not.toContain('password');
  });

  it('returns approval required with the approval id', async () => {
    const d = deps();
    const out = await createArgsGuard(d.base)({ tool: 't', policy, args: { amount: 500 } });
    expect(out.kind).toBe('blocked');
    expect((out as { message: string }).message).toMatch(/^Approval required: .*approval id: a1\)\.$/);
    expect(d.decision).toHaveBeenCalledWith(expect.objectContaining({ decision: 'approval_required', rule: 'args_policy.big' }));
  });

  it('proceeds on an approved reservation and settles it', async () => {
    const d = deps({ approve: vi.fn(() => vi.fn(async () => ({ approved: true as const, id: 'a2' }))) });
    const out = await createArgsGuard(d.base)({ tool: 't', policy, args: { amount: 500 } });
    expect(out.kind).toBe('proceed');
    if (out.kind !== 'proceed') return;
    await out.settle.dispatched();
    await out.settle.result(true);
    expect(d.settler.finalize).toHaveBeenCalledWith('a2');
    expect(d.settler.executionResult).toHaveBeenCalledWith('a2', true);
    await out.settle.preSendFailure();
    expect(d.settler.release).toHaveBeenCalledWith('a2');
  });

  it('turns approval into deny when no approval service is wired', async () => {
    const d = deps({ approve: undefined, settler: undefined });
    const out = await createArgsGuard(d.base)({ tool: 't', policy, args: { amount: 500 } });
    expect(out).toEqual({ kind: 'blocked', message: 'Denied by policy.args_policy.big' });
  });

  it('refuses callers without a profile token', async () => {
    const d = deps({ approve: vi.fn(() => vi.fn(async () => ({ approved: false as const, refused: 'approval_requires_profile_token' as const }))) });
    const out = await createArgsGuard(d.base)({ tool: 't', policy, args: { amount: 500 } });
    expect(out).toEqual({ kind: 'blocked', message: 'Denied by policy.args_policy.big' });
  });

  it('dry run denies but never reserves an approval', async () => {
    const d = deps();
    const ok = await createArgsGuard(d.base)({ tool: 't', policy, args: { amount: 500 }, dryRun: true });
    expect(ok.kind).toBe('proceed');
    expect(d.approve).not.toHaveBeenCalled();
    const no = await createArgsGuard(d.base)({ tool: 't', policy, args: { body: 'password' }, dryRun: true });
    expect(no.kind).toBe('blocked');
  });

  it('fails closed when the breaker is unavailable and releases the reservation', async () => {
    const breaker = { config: { mode: 'enforce' }, record: vi.fn(async () => { throw new Error('x'); }), securityDenial: vi.fn(async () => { throw new Error('x'); }) };
    const d = deps({ breaker: breaker as never, approve: vi.fn(() => vi.fn(async () => ({ approved: true as const, id: 'a3' }))) });
    const out = await createArgsGuard(d.base)({ tool: 't', policy, args: { amount: 500 } });
    expect(out).toEqual({ kind: 'blocked', message: 'breaker_unavailable' });
    expect(d.settler.release).toHaveBeenCalledWith('a3');
  });

  it('denies unevaluable args', async () => {
    const d = deps();
    const out = await createArgsGuard(d.base)({ tool: 't', policy, args: { amount: Number.NaN, body: 'x' } });
    expect(out.kind).toBe('blocked');
  });
});
