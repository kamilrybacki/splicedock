import { describe, it, expect } from 'vitest';
import { toolSchema } from '../../../src/config/schema.js';

const http = (args_policy: unknown) => ({
  type: 'http', name: 'pay', namespace: 'bank', description: 'Pay', method: 'POST',
  url: 'http://x/pay', args_policy,
});

describe('args_policy in tool config', () => {
  it('accepts a policy on an http tool', () => {
    const parsed = toolSchema.parse(http({ rules: [{ when: { path: 'amount', gt: 100 }, action: 'approval' }] }));
    expect(parsed).toHaveProperty('args_policy');
  });

  it('accepts a policy on an mcp_proxy tool with a tool glob', () => {
    expect(() => toolSchema.parse({
      type: 'mcp_proxy', name: 'mail', service_dns: 'mail.svc',
      args_policy: { rules: [{ tool: 'mail__send*', when: { path: 'to', not_in: ['me@example.com'] }, action: 'approval' }] },
    })).not.toThrow();
  });

  it('fails load on an invalid regex', () => {
    expect(() => toolSchema.parse(http({ rules: [{ when: { path: 'body', regex: '(' }, action: 'deny' }] }))).toThrow(/invalid regex/);
  });

  it('fails load on an unknown action', () => {
    expect(() => toolSchema.parse(http({ rules: [{ when: { path: 'a', exists: true }, action: 'allow' }] }))).toThrow();
  });

  it('is optional', () => {
    expect(() => toolSchema.parse(http(undefined))).not.toThrow();
  });
});
