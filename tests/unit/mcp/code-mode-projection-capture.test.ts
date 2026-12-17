import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProfileService } from '../../../src/services/profiles/base.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import { unusedBroker } from '../../helpers/broker.js';
import type { Projection } from '../../../src/contracts/outbound/replay-projection.js';

const handlers = new Map<string, (req: unknown) => unknown>();
const preflight = vi.hoisted(() => ({ run: null as null | ((o: { capture?: (r: unknown) => void }) => Promise<unknown>) }));

vi.mock('@modelcontextprotocol/sdk/server/index.js', () => ({
  Server: vi.fn().mockImplementation(function () {
    return {
      setRequestHandler: vi.fn((schema: string, handler: (req: unknown) => unknown) => { handlers.set(schema, handler); }),
      connect: vi.fn(),
      getClientVersion: vi.fn(() => undefined),
    };
  }),
}));
vi.mock('@modelcontextprotocol/sdk/types.js', () => ({
  ListToolsRequestSchema: 'ListToolsRequestSchema',
  CallToolRequestSchema: 'CallToolRequestSchema',
}));
vi.mock('@modelcontextprotocol/sdk/server/sse.js', () => ({ SSEServerTransport: vi.fn() }));
vi.mock('../../../src/services/code-mode/preflight.js', () => ({
  executeWithPreflight: (o: { capture?: (r: unknown) => void }) => preflight.run!(o),
}));

const { buildMcpServer } = await import('../../../src/services/mcp/adapters/express/server.js');
const { codeModeDef } = await import('../../../src/services/code-mode/base.js');
const { runWithCaller } = await import('../../../src/common/request/context.js');

function setup(record: ReturnType<typeof vi.fn>) {
  handlers.clear();
  const pr = new ProfileRegistry();
  pr.addFileProfile('p', { tools: [], enable_code_mode: true } as never);
  const repo = { record, listByRun: vi.fn(), purgeExpired: vi.fn() };
  buildMcpServer('p', new ProfileService(pr, new ToolRegistry()), new Map(), new ToolRegistry(), [], [], { resolve: async () => [] } as never,
    null, undefined, unusedBroker(), undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, [], repo as never);
}
const run = () =>
  runWithCaller({ profile: 'p', tokenId: 't1', authenticated: true } as never, () =>
    (handlers.get('CallToolRequestSchema') as (r: unknown, e: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>)(
      { params: { name: codeModeDef.name, arguments: { code: 'noop' } } }, { signal: undefined }));

describe('code-mode replay projection capture', () => {
  beforeEach(() => {
    process.env.SPLICEDOCK_CODE_MODE_PREFLIGHT = 'observe';
    process.env.SPLICEDOCK_CODE_MODE_PREFLIGHT_PROFILES = 'p';
    process.env.SPLICEDOCK_CODE_MODE_MOCK_URL = 'http://mock.local';
    process.env.SPLICEDOCK_CODE_MODE_REVIEW_URL = 'http://review.local';
  });

  it('persists redacted projections for the run under the calling profile', async () => {
    const record = vi.fn(async () => undefined);
    preflight.run = async o => {
      o.capture?.({ runId: 'run-1', phase: 'preview', seq: 0, entry: { tool: 'h', method: 'POST', url: 'https://x.test/p?token=SECRET', body: '{"a":"SECRETBODY"}' } });
      return { content: [{ type: 'text', text: 'done' }] };
    };
    setup(record);
    const r = await run();
    expect(r.content[0]!.text).toBe('done');
    expect(record).toHaveBeenCalledTimes(1);
    const [profile, runId, rows] = record.mock.calls[0] as unknown as [string, string, Projection[]];
    expect(profile).toBe('p');
    expect(runId).toBe('run-1');
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain('SECRET');
  });

  it('does not change the run outcome when storage fails', async () => {
    const record = vi.fn(async () => { throw new Error('db down'); });
    preflight.run = async o => {
      o.capture?.({ runId: 'run-2', phase: 'live', seq: 1, entry: { tool: 'h', method: 'GET', url: 'https://x.test/', body: '' } });
      return { content: [{ type: 'text', text: 'ok' }] };
    };
    setup(record);
    const r = await run();
    expect(r.isError).toBeFalsy();
    expect(r.content[0]!.text).toBe('ok');
  });

  it('records nothing when no operation was observed', async () => {
    const record = vi.fn(async () => undefined);
    preflight.run = async () => ({ content: [{ type: 'text', text: 'ok' }] });
    setup(record);
    await run();
    expect(record).not.toHaveBeenCalled();
  });
});
