import { describe, it, expect } from 'vitest';
import {
  AccessPolicyError, createAccessPolicyValidator, createFilePolicySource, normalizeStoredPolicy,
} from '../../../src/services/policy/access.js';
import type { ToolAccessPolicy } from '../../../src/config/types.js';
import type { ToolConfig } from '../../../src/config/schema.js';
import { callCliPassthrough, configurePassthrough, type ApprovalHookFactory } from '../../../src/services/tools/adapters/cli/passthrough.js';
import { runWithCaller } from '../../../src/common/request/context.js';
import { builtinCliProfiles, cliPolicyHooks } from '../../helpers/cli-profiles.js';
import { unusedBroker } from '../../helpers/broker.js';
import { cliPassthroughTool, cliPolicy, mcpProxyTool } from '../../helpers/config.js';

describe('createFilePolicySource', () => {
  const dflt: ToolAccessPolicy = { cli: cliPolicy({ deny_subcommands: ['a'] }) };
  const own: ToolAccessPolicy = { require_strong: true };
  const profiles: Record<string, { policy: Record<string, ToolAccessPolicy> }> = { p: { policy: { t: own } }, q: { policy: {} } };
  const source = createFilePolicySource(name => profiles[name], { current: { t: dflt, only_default: dflt } });

  it('a profile entry replaces the default entry whole', () => {
    expect(source('t', 'p')).toEqual(own);
  });
  it('falls back to the default when the profile has no entry', () => {
    expect(source('t', 'q')).toEqual(dflt);
    expect(source('t', 'unknown-profile')).toEqual(dflt);
    expect(source('t')).toEqual(dflt);
  });
  it('is undefined when neither side names the tool', () => {
    expect(source('nope', 'p')).toBeUndefined();
  });
  it('does not resolve inherited object keys as tools', () => {
    expect(source('toString', 'p')).toBeUndefined();
    expect(source('constructor')).toBeUndefined();
  });
});

describe('normalizeStoredPolicy', () => {
  it('passes the access shape through', () => {
    const p = normalizeStoredPolicy({ cli: { max_args: 3 }, require_strong: true }, 'w');
    expect(p?.cli?.max_args).toBe(3);
    expect(p?.require_strong).toBe(true);
  });
  it('wraps a legacy flat row as cli rules', () => {
    expect(normalizeStoredPolicy({ max_args: 5, audit: false }, 'w')).toEqual({ cli: { max_args: 5, audit: false } });
  });
  it('drops the keys removed in 3.0', () => {
    const p = normalizeStoredPolicy({ max_args: 5, on_violation: 'deny', value_flags: ['--x'], boolean_flags: ['--y'] }, 'w');
    expect(p?.cli?.max_args).toBe(5);
    expect(Object.keys(p?.cli ?? {})).not.toEqual(expect.arrayContaining(['on_violation']));
    expect(p?.cli).not.toHaveProperty('value_flags');
    expect(p?.cli).not.toHaveProperty('boolean_flags');
    expect(p?.cli).not.toHaveProperty('on_violation');
  });
  it.each([[null], ['x'], [[1]], [42]])('returns null for a non-object row (%j)', raw => {
    expect(normalizeStoredPolicy(raw, 'w')).toBeNull();
  });
  it('returns null for an invalid row', () => {
    expect(normalizeStoredPolicy({ cli: { max_args: 'many' } }, 'w')).toBeNull();
    expect(normalizeStoredPolicy({ bogus_key: 1 }, 'w')).toBeNull();
  });
});

describe('createAccessPolicyValidator', () => {
  const tools: Record<string, ToolConfig> = {
    gh: cliPassthroughTool({ name: 'gh', command: 'gh', description: 'd', env: [], timeout_ms: 5000 }),
    mail: mcpProxyTool({ name: 'mail', service_dns: 'mail.svc' }),
    pay: { type: 'http', name: 'pay', namespace: 'b', description: 'd', method: 'POST', url: 'http://x' } as ToolConfig,
  };
  const check = createAccessPolicyValidator(n => tools[n], builtinCliProfiles);
  const rules = (extra: Record<string, unknown> = {}, regex = 'ok') =>
    ({ args: { rules: [{ when: { path: 'a', regex }, action: 'deny', ...extra }] } }) as unknown as ToolAccessPolicy;

  it('accepts valid policies for each tool type', () => {
    expect(() => check('gh', { cli: cliPolicy({ deny_subcommands: ['auth'] }), require_strong: true })).not.toThrow();
    expect(() => check('mail', rules({ tool: 'mail__send*' }))).not.toThrow();
    expect(() => check('pay', rules())).not.toThrow();
  });
  it('rejects an unknown tool', () => {
    expect(() => check('x', { require_strong: true })).toThrow(AccessPolicyError);
    expect(() => check('x', { require_strong: true })).toThrow(/no tool named 'x'/);
  });
  it('rejects cli rules on a non-cli_passthrough tool', () => {
    expect(() => check('mail', { cli: cliPolicy({ deny_subcommands: ['a'] }) })).toThrow(/'cli' rules apply to cli_passthrough tools only/);
  });
  it('rejects an args tool glob outside mcp_proxy', () => {
    expect(() => check('pay', rules({ tool: 'x*' }))).toThrow(/args\.rules\[0\]\.tool: a tool glob applies to mcp_proxy tools only/);
  });
  it('prefixes uncompilable cli rules with cli:', () => {
    expect(() => check('gh', { cli: cliPolicy({ deny_args_regex: ['('] }) })).toThrow(/^cli: /);
  });
  it('prefixes uncompilable args rules with args:', () => {
    expect(() => check('pay', rules({}, '('))).toThrow(/^args: /);
  });
});

describe('require_strong in the resolved policy makes CLI approvals strong', () => {
  const tool = cliPassthroughTool({ name: 'echo_tool', command: 'echo', description: 't', env: [], timeout_ms: 5000 });
  const caller = { profile: 'test', tokenId: 'one', authenticated: true };
  const policy = { approval_subcommand_paths: [['hello']], allow_subcommand_paths: [['hello']] } as never;

  it.each([[{ require_strong: true }, true], [{}, false]])('resolved %j gives ctx.requireStrong=%s', async (extra, strong) => {
    const seen: Array<boolean | undefined> = [];
    const factory: ApprovalHookFactory = (_t, ctx) => {
      seen.push(ctx.requireStrong);
      return () => ({ approved: false, id: 'p1', expires_at: Date.now() + 60_000 });
    };
    configurePassthrough({ cliProfiles: builtinCliProfiles, ...cliPolicyHooks(policy, extra), approvalHookFactory: factory });
    try {
      const out = await runWithCaller(caller, () => callCliPassthrough(tool, 'run', { args: ['hello'] }, ['echo'], unusedBroker()));
      expect(out.content[0]!.text).toContain('p1');
      expect(seen).toEqual([strong]);
    } finally {
      configurePassthrough({ cliProfiles: builtinCliProfiles });
    }
  });
});
