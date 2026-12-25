// What the audit log gets for a CLI passthrough call that did not run.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runWithCaller } from '../../../src/common/request/context.js';
import { callCliPassthrough, configurePassthrough } from '../../../src/services/tools/adapters/cli/passthrough.js';
import { builtinCliProfiles, cliPolicyHooks } from '../../helpers/cli-profiles.js';
import { unusedBroker } from '../../helpers/broker.js';
import { cliPassthroughTool } from '../../helpers/config.js';

const caller = { profile: 'test', tokenId: 'one', authenticated: true };
const gh = cliPassthroughTool({ name: 'gh', command: 'gh', description: 'gh' });
const node = cliPassthroughTool({ name: 'node', command: 'node', description: 'node' });
const auditSink = vi.fn();
const metricsSink = vi.fn();

beforeEach(() => { auditSink.mockReset(); metricsSink.mockReset(); });

const run = (tool: typeof gh, args: string[], whitelist = [tool.command]) =>
  runWithCaller(caller, () => callCliPassthrough(tool, 'run', { args }, whitelist, unusedBroker()));

describe('audit rows of refused CLI passthrough calls', () => {
  it.each([
    ['a command outside the whitelist', ['pr', 'list'], [] as string[], 'cli_whitelist', 0],
    ['a command that prints a credential', ['auth', 'token'], ['gh'], 'credential_print', 2],
    ['a command that the gateway never runs', ['api', '/user'], ['gh'], 'broker_required', 2],
  ])('records %s as denied', async (_label, args, whitelist, rule, argvLen) => {
    configurePassthrough({ cliProfiles: builtinCliProfiles, auditSink, metricsSink });
    expect((await run(gh, args, whitelist)).isError).toBe(true);
    expect(auditSink.mock.calls).toEqual([[{ tool: 'gh', decision: 'deny', rule, argv_len: argvLen }]]);
    expect(metricsSink.mock.calls).toEqual([[{ tool: 'gh', decision: 'deny', rule }]]);
  });

  it('records a call that waits for a person as held, and one that nobody can approve as denied', async () => {
    const policy = cliPolicyHooks({ approval_subcommands: ['deploy'] });
    const held = async () => ({ approved: false as const, id: 'a1', expires_at: Date.now() + 60_000 });
    configurePassthrough({ ...policy, auditSink, metricsSink, approvalHookFactory: () => held });
    expect((await run(node, ['deploy'])).content[0]!.text).toContain('Approval required');
    configurePassthrough({ ...policy, auditSink, metricsSink });
    expect((await run(node, ['deploy'])).content[0]!.text).toContain('Denied by policy');
    expect(auditSink.mock.calls.map(([row]) => (row as { decision: string }).decision)).toEqual(['approval', 'deny']);
  });
});
