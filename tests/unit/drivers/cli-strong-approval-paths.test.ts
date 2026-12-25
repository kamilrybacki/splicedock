// Strong-approval paths (gh: `repo delete`, #29): a gh tool runs them only when
// its policy routes them to approval, and that approval always needs WebAuthn.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { CircuitBreaker } from '../../../src/services/policy/breaker/index.js';
import { compilePolicy } from '../../../src/services/policy/cli/rules.js';
import type { CliToolPolicy } from '../../../src/config/schema.js';
import { callCliPassthrough, commandRefusal, configurePassthrough, type ApprovalHookFactory } from '../../../src/services/tools/adapters/cli/passthrough.js';
import { runWithCaller } from '../../../src/common/request/context.js';
import { sqliteDb } from '../../helpers/sqlite.js';
import { builtinCliProfiles, cliPolicyHooks, cliProfile, useBuiltinCliProfiles } from '../../helpers/cli-profiles.js';
import { unusedBroker } from '../../helpers/broker.js';
import { cliPassthroughTool } from '../../helpers/config.js';

useBuiltinCliProfiles();

const caller = { profile: 'test', tokenId: 'one', authenticated: true };
const breakerConfig = {
  enabled: true, mode: 'enforce' as const, window_seconds: 60, deny_threshold: 1,
  cooldown_seconds: 1800, half_open_probes: 3, scopes: ['token'], read_allowlist: [],
};

// The policy from docs/architecture.md ("Strong-consent YAML tools").
const repoDeletePolicy = {
  allow_subcommand_paths: [['repo', 'delete']],
  approval_subcommand_paths: [['repo', 'delete']],
};

// Access policy is profile-side: tests serve it through the policy resolver hook.
const tool = (name = 'gh') => (cliPassthroughTool({
  name, command: 'gh',
  description: 'test', env: [], timeout_ms: 5000,
}));
const withPolicy = (policy: Record<string, unknown>) =>
  cliPolicyHooks(policy as unknown as CliToolPolicy);

// A fake `gh` first on PATH, so the tests never depend on the real binary.
let binDir: string;
let savedPath: string | undefined;
beforeAll(() => {
  binDir = mkdtempSync(join(tmpdir(), 'fake-gh-'));
  writeFileSync(join(binDir, 'gh'), '#!/bin/sh\necho "fake gh $*"\n');
  chmodSync(join(binDir, 'gh'), 0o755);
  savedPath = process.env.PATH;
  process.env.PATH = `${binDir}${delimiter}${savedPath ?? ''}`;
});
afterAll(() => {
  process.env.PATH = savedPath;
  rmSync(binDir, { recursive: true, force: true });
});

describe('gh repo delete as a YAML tool', () => {
  it('the documented policy compiles (approval path not shadowed by a deny)', () => {
    expect(() => compilePolicy(repoDeletePolicy as unknown as CliToolPolicy, { profile: cliProfile('gh') })).not.toThrow();
  });

  it.each<[string, unknown, object | undefined]>([
    ['a delete that no approval rule covers', ['repo', 'delete', 'owner/repo'], { rule: 'hard_deny', text: 'Denied by policy.hard_deny: this command runs only when an approval rule covers it' }],
    ['a command that no rule can allow', ['api', '/user'], { rule: 'broker_required', text: 'Denied by policy.broker_required: the gateway never runs this command' }],
    ['a command that prints a credential', ['auth', 'token'], { rule: 'credential_print', text: expect.stringMatching(/^Denied: .*credential_print_denied:gh_auth_token/) }],
    ['arguments that are no list', 'pr list', { rule: 'invalid_arguments', text: "'args' must be an array of strings" }],
    ['an argument that is too long for the system', ['pr', 'comment', 'ż'.repeat(65_536)], { rule: 'invalid_arguments', text: "'args' item 2 has more than 131071 bytes. The system starts no command with it" }],
    ['a call that runs', ['pr', 'list'], undefined],
  ])('tells before anybody is asked that the rules refuse %s', async (_name, args, refusal) => {
    configurePassthrough({ cliProfiles: builtinCliProfiles });
    expect(await commandRefusal(tool(), { args })).toEqual(refusal);
  });

  it('starts nothing with an argument that is too long for the system, and says so', async () => {
    configurePassthrough({ cliProfiles: builtinCliProfiles });
    const call = async (length: number) => (await runWithCaller(caller, () =>
      callCliPassthrough(tool(), 'run', { args: ['pr', 'comment', 'x'.repeat(length)] }, ['gh'], unusedBroker()))).content[0]!.text;
    expect(await call(131_071)).toMatch(/^fake gh pr comment x+/);
    expect(await call(131_072)).toContain('more than 131071 bytes');
  });

  it('a gh tool whose policy does not route repo delete to approval refuses it and counts a denial', async () => {
    const breaker = await CircuitBreaker.create(sqliteDb(new Database(':memory:')), breakerConfig);
    configurePassthrough({ cliProfiles: builtinCliProfiles, circuitBreaker: breaker});
    try {
      const out = await runWithCaller(caller, () =>
        callCliPassthrough(tool(), 'run', { args: ['repo', 'delete', 'owner/repo', '--yes'] }, ['gh'], unusedBroker()));
      expect(out.isError).toBe(true);
      expect(out.content[0]!.text).toContain('hard_deny');
      expect(out.content[0]!.text).not.toContain('fake gh');
      expect((await breaker.list())[0]?.state).toBe('open');
    } finally {
      configurePassthrough({ cliProfiles: builtinCliProfiles });
    }
  });

  it('ambiguous argv around repo delete is refused before policy', async () => {
    configurePassthrough({ cliProfiles: builtinCliProfiles, ...withPolicy(repoDeletePolicy) });
    const out = await runWithCaller(caller, () =>
      callCliPassthrough(tool('gh_repo_delete'), 'run', { args: ['--unknown-flag', 'repo', 'delete', 'x'] }, ['gh'], unusedBroker()));
    expect(out.isError).toBe(true);
    expect(out.content[0]!.text).toMatch(/broker_required|ambiguous_argv/);
    expect(out.content[0]!.text).not.toContain('fake gh');
  });

  it('a tool routing repo delete to approval asks for strong consent and does not run', async () => {
    const seen: Array<{ tool: string; requireStrong?: boolean }> = [];
    const factory: ApprovalHookFactory = (toolName, ctx) => {
      seen.push({ tool: toolName, requireStrong: ctx.requireStrong });
      return () => ({ approved: false, id: 'pending-1', expires_at: Date.now() + 60_000 });
    };
    configurePassthrough({ cliProfiles: builtinCliProfiles, ...withPolicy(repoDeletePolicy), approvalHookFactory: factory});
    try {
      const out = await runWithCaller(caller, () =>
        callCliPassthrough(tool('gh_repo_delete'), 'run', { args: ['repo', 'delete', 'owner/repo', '--yes'] }, ['gh'], unusedBroker()));
      expect(seen).toEqual([{ tool: 'gh_repo_delete', requireStrong: true }]);
      expect(out.isError).toBe(true);
      expect(out.content[0]!.text).toContain('pending-1');
      expect(out.content[0]!.text).not.toContain('fake gh');
    } finally {
      configurePassthrough({ cliProfiles: builtinCliProfiles });
    }
  });

  it('other gh commands keep weak consent', async () => {
    const seen: Array<boolean | undefined> = [];
    configurePassthrough({ cliProfiles: builtinCliProfiles, ...withPolicy({ approval_subcommand_paths: [['pr', 'merge']] }), approvalHookFactory: (_t, ctx) => {
      seen.push(ctx.requireStrong);
      return () => ({ approved: false, id: 'pending-2', expires_at: Date.now() + 60_000 });
    }});
    try {
      await runWithCaller(caller, () =>
        callCliPassthrough(tool('gh_pr_merge'), 'run', { args: ['pr', 'merge', '1'] }, ['gh'], unusedBroker()));
      expect(seen).toEqual([false]);
    } finally {
      configurePassthrough({ cliProfiles: builtinCliProfiles });
    }
  });
});
