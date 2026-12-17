import { describe, it, expect, beforeEach } from 'vitest';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { ApprovalService } from '../../../src/services/approvals/base.js';
import { runWithCaller } from '../../../src/common/request/context.js';
import { canonicalJson } from '../../../src/services/policy/args/canonical.js';
import { idOf } from '../../helpers/approval.js';

const A1 = { profile: 'profA', tokenId: 'tok-1', authenticated: true };
const A2 = { profile: 'profA', tokenId: 'tok-2', authenticated: true };

describe('ApprovalService.makeArgsHook', () => {
  let store: SplicedockStore;
  let svc: ApprovalService;
  beforeEach(async () => {
    store = await SplicedockStore.open(':memory:');
    svc = new ApprovalService({ store, ttlMs: 600_000, sweepIntervalMs: 0 });
  });
  const call = async (args: unknown, caller = A1, tool = 'bank__pay') =>
    await runWithCaller(caller, () => svc.makeArgsHook(tool)(canonicalJson(args), 'big-payment'));

  it('creates a pending row, then approval is one-shot for the same args in any key order', async () => {
    const first = await call({ amount: 500, to: 'x' });
    expect(first.approved).toBe(false);
    if (first.approved || 'refused' in first) throw new Error('unexpected');
    expect(await svc.approve(first.id, 'admin')).toBe(true);
    const second = await call({ to: 'x', amount: 500 });
    expect(second.approved).toBe(true);
    expect(await svc.finalize(first.id)).toBe(true);
    const third = await call({ to: 'x', amount: 500 });
    expect(third.approved).toBe(false);
  });

  it('a changed argument needs a new approval', async () => {
    const first = await call({ amount: 500 });
    await svc.approve(idOf(first) as string, 'admin');
    const other = await call({ amount: 501 });
    expect(other.approved).toBe(false);
    expect(idOf(other)).not.toBe(idOf(first));
  });

  it('a different tool or token does not reuse the approval', async () => {
    const first = await call({ amount: 500 });
    await svc.approve(idOf(first) as string, 'admin');
    expect((await call({ amount: 500 }, A1, 'bank__other')).approved).toBe(false);
    expect((await call({ amount: 500 }, A2)).approved).toBe(false);
  });

  it('refuses an unauthenticated caller', async () => {
    const res = await runWithCaller({ profile: 'p', tokenId: 'legacy-query', authenticated: false }, () => svc.makeArgsHook('t')('{}', 'r'));
    expect(res).toEqual({ approved: false, refused: 'approval_requires_profile_token' });
  });

  it('shows a redacted preview in the payload and in the stored view', async () => {
    const res = await call({ amount: 5, password: 'hunter2hunter2' });
    if (res.approved || 'refused' in res) throw new Error('unexpected');
    const text = JSON.stringify(res.payload);
    expect(text).toContain('amount');
    expect(text).not.toContain('hunter2');
    const row = await svc.get(res.id);
    expect(JSON.stringify(row)).not.toContain('hunter2');
  });
});
