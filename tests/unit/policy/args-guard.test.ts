import { describe, it, expect, vi } from 'vitest';
import { setLogSink } from '../../../src/common/logger.js';
import { createArgsGuard, type ArgsGuardDeps } from '../../../src/services/policy/args/guard.js';
import type { ToolAccessPolicy } from '../../../src/config/types.js';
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
  const base: ArgsGuardDeps = { profile: () => 'p', accessPolicy: async () => ({ args: policy }), audit, metrics, decision, approve, settler, now: () => Date.now(), ...over };
  return { base, audit, metrics, decision, settler, approve };
}

describe('args guard', () => {
  it('allows when nothing matches and does not audit', async () => {
    const d = deps();
    const out = await createArgsGuard(d.base)({ tool: 't', configName: 't', args: { amount: 5 } });
    expect(out.kind).toBe('proceed');
    expect(d.audit).not.toHaveBeenCalled();
  });

  it('denies with a structured message and audits only the rule', async () => {
    const d = deps();
    const out = await createArgsGuard(d.base)({ tool: 't', configName: 't', args: { body: 'my password', amount: 500 } });
    expect(out).toEqual({ kind: 'blocked', message: 'Denied by policy.args_policy.secret' });
    expect(d.audit).toHaveBeenCalledWith({ tool: 't', decision: 'deny', rule: 'args_policy.secret', argv_len: 2 });
    expect(JSON.stringify(d.audit.mock.calls)).not.toContain('password');
  });

  it('logs a denial with the rule and no argument values, and no line for a held call', async () => {
    const lines: string[] = [];
    setLogSink(line => lines.push(line));
    try {
      const guard = createArgsGuard(deps().base);
      await guard({ tool: 'mail__send', configName: 'send', args: { body: 'my password' } });
      await guard({ tool: 'mail__send', configName: 'send', args: { amount: 500 } });
    } finally {
      setLogSink(() => {});
    }
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({ level: 'warn', message: 'args policy deny', tool: 'mail__send', rule: 'args_policy.secret', argv_len: 1 });
    expect(lines[0]).not.toContain('my password');
  });

  it('returns approval required with the approval id', async () => {
    const d = deps();
    const out = await createArgsGuard(d.base)({ tool: 't', configName: 't', args: { amount: 500 } });
    expect(out.kind).toBe('blocked');
    expect((out as { message: string }).message).toMatch(/^Approval required: .*approval id: a1\)\.$/);
    expect(d.decision).toHaveBeenCalledWith(expect.objectContaining({ decision: 'approval_required', rule: 'args_policy.big' }));
    expect(d.audit).toHaveBeenCalledWith({ tool: 't', decision: 'approval', rule: 'args_policy.big', argv_len: 1 });
  });

  it('proceeds on an approved reservation and settles it', async () => {
    const d = deps({ approve: vi.fn(() => vi.fn(async () => ({ approved: true as const, id: 'a2' }))) });
    const out = await createArgsGuard(d.base)({ tool: 't', configName: 't', args: { amount: 500 } });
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
    const out = await createArgsGuard(d.base)({ tool: 't', configName: 't', args: { amount: 500 } });
    expect(out).toEqual({ kind: 'blocked', message: 'Denied by policy.args_policy.big' });
  });

  it.each([
    ['by the other rules of its tool', { rule: 'hard_deny', text: 'Denied by policy.hard_deny: a reason' }, 'securityDenial'],
    ['because of its arguments', { rule: 'invalid_arguments', text: "Missing required parameter 'id'" }, 'record'],
  ] as const)('asks nobody about a call that is refused anyway %s', async (_name, refusal, counted) => {
    const breaker = { securityDenial: vi.fn(async () => undefined), record: vi.fn(async () => undefined), config: { mode: 'observe' } };
    const d = deps({ breaker: breaker as never });
    const call = { tool: 't__run', configName: 't', refusal: async () => refusal };
    expect(await createArgsGuard(d.base)({ ...call, args: { amount: 500 } })).toEqual({ kind: 'blocked', message: refusal.text });
    expect(d.approve).not.toHaveBeenCalled();
    expect(d.audit).toHaveBeenCalledWith({ tool: 't', decision: 'deny', rule: refusal.rule, argv_len: 1 });
    expect(breaker[counted]).toHaveBeenCalledTimes(1);
    // A rule that denies comes first, and a call that no rule holds is the driver's.
    expect(await createArgsGuard(d.base)({ ...call, args: { body: 'password' } })).toEqual({ kind: 'blocked', message: 'Denied by policy.args_policy.secret' });
    expect((await createArgsGuard(d.base)({ ...call, args: { amount: 5 } })).kind).toBe('proceed');
  });

  it('refuses callers without a profile token', async () => {
    const d = deps({ approve: vi.fn(() => vi.fn(async () => ({ approved: false as const, refused: 'approval_requires_profile_token' as const }))) });
    const out = await createArgsGuard(d.base)({ tool: 't', configName: 't', args: { amount: 500 } });
    expect(out).toEqual({ kind: 'blocked', message: 'Denied by policy.args_policy.big' });
  });

  it('a simulated call that nothing follows is denied by rules but asks for no approval', async () => {
    const d = deps();
    const ok = await createArgsGuard(d.base)({ tool: 't', configName: 't', args: { amount: 500 }, simulated: 'observe' });
    expect(ok.kind).toBe('proceed');
    expect(d.approve).not.toHaveBeenCalled();
    const no = await createArgsGuard(d.base)({ tool: 't', configName: 't', args: { body: 'password' }, simulated: 'observe' });
    expect(no.kind).toBe('blocked');
  });

  it('a simulated call before a real run needs its approval, and can give it back', async () => {
    const waiting = deps();
    const held = await createArgsGuard(waiting.base)({ tool: 't', configName: 't', args: { amount: 500 }, simulated: 'enforce' });
    expect(held.kind).toBe('blocked');

    const d = deps({ approve: vi.fn(() => vi.fn(async () => ({ approved: true as const, id: 'a9' }))) });
    const out = await createArgsGuard(d.base)({ tool: 't', configName: 't', args: { amount: 500 }, simulated: 'enforce' });
    if (out.kind !== 'proceed') throw new Error('expected the call to proceed');
    expect(d.audit).not.toHaveBeenCalled();
    await out.settle.preSendFailure();
    expect(d.settler.release).toHaveBeenCalledWith('a9');
    expect(d.settler.finalize).not.toHaveBeenCalled();
  });

  it('fails closed when the breaker is unavailable and releases the reservation', async () => {
    const breaker = { config: { mode: 'enforce' }, record: vi.fn(async () => { throw new Error('x'); }), securityDenial: vi.fn(async () => { throw new Error('x'); }) };
    const d = deps({ breaker: breaker as never, approve: vi.fn(() => vi.fn(async () => ({ approved: true as const, id: 'a3' }))) });
    const out = await createArgsGuard(d.base)({ tool: 't', configName: 't', args: { amount: 500 } });
    expect(out).toEqual({ kind: 'blocked', message: 'breaker_unavailable' });
    expect(d.settler.release).toHaveBeenCalledWith('a3');
  });

  it.each([['no JSON', Number.NaN], ['too long', 'x'.repeat(65_536)]])('denies arguments that are %s, and says so', async (_name, amount) => {
    const d = deps();
    const out = await createArgsGuard(d.base)({ tool: 't', configName: 't', args: { amount, body: 'x' } });
    expect(out).toEqual({
      kind: 'blocked',
      message: 'Denied by policy.args_policy.unevaluable: the arguments are longer than 65536 characters as JSON, nested deeper than 32 levels, or no JSON',
    });
  });

  it('reads the access policy of the called tool by its config name', async () => {
    const accessPolicy = vi.fn(async () => undefined as ToolAccessPolicy | undefined);
    const d = deps({ accessPolicy });
    const out = await createArgsGuard(d.base)({ tool: 'ns__t', configName: 't', args: { body: 'password' } });
    expect(accessPolicy).toHaveBeenCalledWith('t');
    expect(out.kind).toBe('proceed');
  });

  it('a policy without an args section never blocks', async () => {
    const d = deps({ accessPolicy: async () => ({ require_strong: true }) });
    const out = await createArgsGuard(d.base)({ tool: 't', configName: 't', args: { body: 'password' } });
    expect(out.kind).toBe('proceed');
    expect(d.approve).not.toHaveBeenCalled();
  });

  it.each([[true, true], [undefined, false]])('require_strong=%s makes the args approval strong=%s', async (requireStrong, strong) => {
    const d = deps({ accessPolicy: async () => ({ args: policy, ...(requireStrong ? { require_strong: true } : {}) }) });
    await createArgsGuard(d.base)({ tool: 't', configName: 't', args: { amount: 500 } });
    expect(d.approve).toHaveBeenCalledWith('t', strong);
  });

  describe('after text from outside', () => {
    const after = (holds: boolean) => ({ source: 'mail', holds, noted: vi.fn() });

    it('changes nothing while nothing is held, and leaves counting to whoever sends the call', async () => {
      const [d, a] = [deps(), after(false)];
      const guard = createArgsGuard(d.base);
      const out = await guard({ tool: 't', configName: 't', args: { amount: 5 }, after: a });
      expect(out).toMatchObject({ kind: 'proceed' });
      expect(out).not.toHaveProperty('approved');
      expect(await guard({ tool: 't', configName: 't', args: { amount: 500 }, after: a })).toMatchObject({ message: expect.not.stringContaining('after text') });
      expect(a.noted).not.toHaveBeenCalled();
      expect(d.approve).toHaveBeenCalledTimes(1);
    });

    it('asks a person about it when it holds, and says why', async () => {
      const [d, a] = [deps(), after(true)];
      const out = await createArgsGuard(d.base)({ tool: 't', configName: 't', args: { b: 1, amount: 5 }, after: a });
      expect(out).toMatchObject({ kind: 'blocked', message: expect.stringMatching(/^Approval required: \{"approval_id":"a1"\}\. This call changes something, and it comes after text from mail, .* Retry the SAME arguments/) });
      expect(d.approve.mock.results[0]?.value).toHaveBeenCalledWith('{"amount":5,"b":1}', 'after text from mail');
      expect(a.noted).toHaveBeenCalledWith('a1');
      expect(d.audit).toHaveBeenCalledWith({ tool: 't', decision: 'approval', rule: 'outside_text', argv_len: 2 });
    });

    it('goes by the rule where there is one, also with a rule that denies', async () => {
      const [d, a] = [deps(), after(true)];
      const guard = createArgsGuard(d.base);
      expect(await guard({ tool: 't', configName: 't', args: { body: 'my password' }, after: a })).toEqual({ kind: 'blocked', message: 'Denied by policy.args_policy.secret' });
      expect(await guard({ tool: 't', configName: 't', args: { amount: 500 }, after: a })).toMatchObject({ message: expect.not.stringContaining('after text') });
      expect(a.noted).not.toHaveBeenCalled();
    });

    it('lets a call through that a person has approved, and says that it was one', async () => {
      const [d, a] = [deps({ approve: vi.fn(() => vi.fn(async () => ({ approved: true as const, id: 'a2' }))) }), after(true)];
      expect(await createArgsGuard(d.base)({ tool: 't', configName: 't', args: {}, after: a })).toMatchObject({ kind: 'proceed', approved: true });
      expect(a.noted).not.toHaveBeenCalled();
      expect(d.audit).toHaveBeenCalledWith({ tool: 't', decision: 'allow', rule: 'outside_text', argv_len: 0 });
    });

    it('refuses what no person could see as a whole, and does not take that for an attack', async () => {
      const breaker = { config: { mode: 'enforce' }, record: vi.fn(async () => undefined), securityDenial: vi.fn(async () => undefined) };
      const [d, a] = [deps({ accessPolicy: async () => undefined, breaker: breaker as never }), after(true)];
      const out = await createArgsGuard(d.base)({ tool: 't', configName: 't', args: { text: 'x'.repeat(65_536) }, after: a });
      expect(out).toMatchObject({ kind: 'blocked', message: expect.stringContaining('Denied by policy.outside_text: This call changes something, and it comes after text from mail') });
      expect((out as { message: string }).message).toContain('That is not possible, because');
      expect(d.approve).not.toHaveBeenCalled();
      expect(breaker.securityDenial).not.toHaveBeenCalled();
    });

    it('asks nobody about a call that fails anyway', async () => {
      const breaker = { config: { mode: 'enforce' }, record: vi.fn(async () => undefined), securityDenial: vi.fn(async () => undefined) };
      const [d, a] = [deps({ breaker: breaker as never }), after(true)];
      const refusal = async () => ({ rule: 'mcp_guard.sensitive-session', text: 'no', harmless: true as const });
      expect(await createArgsGuard(d.base)({ tool: 't', configName: 't', args: {}, after: a, refusal })).toEqual({ kind: 'blocked', message: 'no' });
      expect(breaker.securityDenial).not.toHaveBeenCalled();
      expect(a.noted).not.toHaveBeenCalled();
    });

    it('explains to a caller without a token why nobody can be asked', async () => {
      const approve = vi.fn(() => vi.fn(async () => ({ approved: false as const, refused: 'approval_requires_profile_token' as const })));
      const out = await createArgsGuard(deps({ approve }).base)({ tool: 't', configName: 't', args: {}, after: after(true) });
      expect(out).toMatchObject({ message: expect.stringContaining('only a caller with a profile token can ask a person') });
    });
  });
});
