import { describe, it, expect } from 'vitest';
import { toolSchema, toolAccessPolicySchema } from '../../../src/config/schema.js';

const http = (extra: Record<string, unknown> = {}) => ({
  type: 'http', name: 'pay', namespace: 'bank', description: 'Pay', method: 'POST',
  url: 'http://x/pay', ...extra,
});
const mcp = (extra: Record<string, unknown> = {}) => ({ type: 'mcp_proxy', name: 'mail', service_dns: 'mail.svc', ...extra });
const rules = [{ when: { path: 'amount', gt: 100 }, action: 'approval' }];

// args_policy moved off the tool definition to profiles.<p>.policy.<tool>.args.
describe('args_policy moved to profile-side policy', () => {
  it.each([['http', http], ['mcp_proxy', mcp]] as const)('a tool-side args_policy on %s is rejected with a pointer to policy.<tool>.args', (_t, make) => {
    const r = toolSchema.safeParse(make({ args_policy: { rules } }));
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain('policy.<tool>.args');
  });

  it('a tool-side policy key is rejected with a pointer to policy.<tool>', () => {
    const r = toolSchema.safeParse(http({ policy: { rules } }));
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain('policy.<tool>');
  });

  it('http and mcp_proxy tools still load without it', () => {
    expect(() => toolSchema.parse(http())).not.toThrow();
    expect(() => toolSchema.parse(mcp())).not.toThrow();
  });
});

describe('args policy in the profile-side access policy', () => {
  it('accepts rules, including a tool glob', () => {
    expect(() => toolAccessPolicySchema.parse({ args: { rules } })).not.toThrow();
    expect(() => toolAccessPolicySchema.parse({
      args: { rules: [{ tool: 'mail__send*', when: { path: 'to', not_in: ['me@example.com'] }, action: 'approval' }] },
    })).not.toThrow();
  });

  it('fails load on an invalid regex', () => {
    expect(() => toolAccessPolicySchema.parse({ args: { rules: [{ when: { path: 'body', regex: '(' }, action: 'deny' }] } })).toThrow(/invalid regex/);
  });

  it('fails load on an unknown action', () => {
    expect(() => toolAccessPolicySchema.parse({ args: { rules: [{ when: { path: 'a', exists: true }, action: 'allow' }] } })).toThrow();
  });

  it('rejects unknown keys (strict)', () => {
    expect(toolAccessPolicySchema.safeParse({ args_policy: { rules } }).success).toBe(false);
  });
});
