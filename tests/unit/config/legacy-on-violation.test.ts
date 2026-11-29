import { describe, it, expect } from 'vitest';
import { cliToolPolicySchema } from '../../../src/config/schema.js';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { PolicyStore } from '../../../src/services/policy/base.js';
import { normalizeStoredPolicy } from '../../../src/services/policy/access.js';

// on_violation was removed: a violation is always denied. New config rejects
// the key loudly; a stored override written before it was removed keeps
// loading, with the key dropped.
describe('removed on_violation key', () => {
  it('is rejected by the policy schema with a removal message', () => {
    const r = cliToolPolicySchema.safeParse({ max_args: 8, on_violation: 'approval', audit: false });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain('on_violation');
  });

  it('is dropped when normalising a stored legacy override', () => {
    const p = normalizeStoredPolicy({ max_args: 5, on_violation: 'deny', audit: false }, 'test');
    expect(p).toEqual({ cli: { max_args: 5, audit: false } });
  });

  it('does not break a stored override that still contains it', async () => {
    const db = await SplicedockStore.open(':memory:');
    await db.setPolicyOverride('a', { max_args: 5, on_violation: 'deny', audit: false } as never);
    const eff = await new PolicyStore(db, () => undefined).effective('a');
    expect(eff?.cli?.max_args).toBe(5);
  });
});
