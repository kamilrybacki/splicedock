import { it, expect, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildMcpServer } from '../../../src/services/mcp/adapters/express/server.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import { ProfileService } from '../../../src/services/profiles/base.js';
import { unusedBroker } from '../../helpers/broker.js';
import type { ArgsGuardOutcome, ArgsSettle } from '../../../src/services/policy/args/guard.js';

async function connect(gate?: (code: string) => Promise<ArgsGuardOutcome>) {
  const profiles = new ProfileRegistry();
  profiles.addRuntimeProfile('ops', { tools: ['demo__*'], enable_code_mode: true });
  const tools = new ToolRegistry();
  const server = buildMcpServer('ops', new ProfileService(profiles, tools), new Map(), tools,
    undefined, undefined, undefined, undefined, undefined, unusedBroker(), undefined, undefined, gate);
  const client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

const settle = (): ArgsSettle & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    dispatched: async () => { calls.push('dispatched'); },
    preSendFailure: async () => { calls.push('preSendFailure'); },
    result: async ok => { calls.push(`result:${ok}`); },
  };
};

it('runs the script untouched when no gate is configured', async () => {
  const { client, close } = await connect();
  try {
    const result = await client.callTool({ name: 'code_mode__execute', arguments: { code: 'return 7;' } });
    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result)).toContain('7');
  } finally { await close(); }
});

it('refuses the script with the gate message and never executes it', async () => {
  const gate = vi.fn(async (): Promise<ArgsGuardOutcome> => ({ kind: 'blocked', message: 'Approval required: {"approval_id":"a1"}' }));
  const { client, close } = await connect(gate);
  try {
    const result = await client.callTool({ name: 'code_mode__execute', arguments: { code: 'return 7;' } });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain('Approval required');
    expect(JSON.stringify(result)).not.toContain('"result":7');
    expect(gate).toHaveBeenCalledWith('return 7;');
  } finally { await close(); }
});

it('executes after a proceed and settles the approval around the run', async () => {
  const s = settle();
  const { client, close } = await connect(async () => ({ kind: 'proceed', settle: s }));
  try {
    const result = await client.callTool({ name: 'code_mode__execute', arguments: { code: 'return 7;' } });
    expect(result.isError).toBeFalsy();
    expect(s.calls).toEqual(['dispatched', 'result:true']);
  } finally { await close(); }
});

it('reports a failed run to the settler', async () => {
  const s = settle();
  const { client, close } = await connect(async () => ({ kind: 'proceed', settle: s }));
  try {
    await client.callTool({ name: 'code_mode__execute', arguments: { code: 'throw new Error("x");' } });
    expect(s.calls[0]).toBe('dispatched');
    expect(s.calls).toHaveLength(2);
  } finally { await close(); }
});
