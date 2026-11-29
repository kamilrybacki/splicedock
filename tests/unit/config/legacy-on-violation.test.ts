import { describe, it, expect } from 'vitest';
import { cliToolPolicySchema } from '../../../src/config/schema.js';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { PolicyStore } from '../../../src/services/policy/base.js';
import type { CliPassthroughToolConfig } from '../../../src/config/types.js';

// on_violation was removed. Old configs and stored overrides that still carry
// it must keep loading. The key is dropped, never an error.
describe('removed on_violation key', () => {
  it('is stripped by the policy schema instead of failing', () => {
    const r = cliToolPolicySchema.safeParse({ max_args: 8, on_violation: 'approval', audit: false });
    expect(r.success).toBe(true);
    expect(r.success && 'on_violation' in r.data).toBe(false);
  });

  it('does not break a stored override that still contains it', async () => {
    const db = await SplicedockStore.open(':memory:');
    await db.setPolicyOverride('a', { max_args: 5, on_violation: 'deny', audit: false } as never);
    const cfg: CliPassthroughToolConfig = {
      type: 'cli_passthrough', name: 'a', description: 'd', command: 'echo',
      deny_subcommands: [], env: [], timeout_ms: 5000,
    };
    const eff = await new PolicyStore(db).effective(cfg);
    expect(eff?.max_args).toBe(5);
  });
});
