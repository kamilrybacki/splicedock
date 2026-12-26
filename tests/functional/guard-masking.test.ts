// The real entrypoint with MCP Guard on, an MCP server that returns secrets, and a program that stands in for sito.

import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_TOKEN, bootMain, waitReady, type Booted } from './main-boot-harness.js';
import { createStubUpstream, type StubUpstream } from './stub-upstream.js';

/** Masks `hunter7` as sito does: the answer of a tool goes in, the same JSON with a placeholder comes out. */
const SITO = `#!/usr/bin/env node
if (process.argv[2] === '--version') { console.log('sito 9.9.9'); process.exit(0); }
let text = '';
process.stdin.on('data', part => { text += part; }).on('end', () => {
  if (!text.includes('hunter7')) return;
  const updatedToolOutput = JSON.parse(text.replaceAll('hunter7', '[secret]')).tool_response;
  console.log(JSON.stringify({ hookSpecificOutput: { updatedToolOutput } }));
});
`;
const KEY = 'sk-' + 'a1'.repeat(12);
const CONFIG = JSON.stringify({ host: 'db', password: 'hunter7' });

interface Answer { readonly content: ReadonlyArray<{ readonly text?: string }>; readonly isError?: boolean }

describe('secrets in the results of an MCP server', () => {
  let upstream: StubUpstream;
  let gateway: Booted;
  let client: Client;

  async function start(withSito: boolean): Promise<void> {
    upstream = await createStubUpstream([
      { name: 'config', description: 'Reads the configuration', response: CONFIG },
      { name: 'key', description: 'Reads the key', response: `key ${KEY}, port 5432` },
    ]);
    gateway = await bootMain({
      config: {
        profiles: { default: { tools: ['*'] } },
        tools: [{ type: 'mcp_proxy', name: 'up', service_dns: upstream.host, port: upstream.port, transport: 'streamable_http' }],
        mcp_guard: { enabled: true },
      },
      env: { SPLICEDOCK_LOG_LEVEL: 'info' },
      prepare: async ({ dir }) => {
        const bin = join(dir, 'bin');
        await mkdir(bin);
        if (withSito) {
          await writeFile(join(bin, 'sito'), SITO);
          await chmod(join(bin, 'sito'), 0o755);
        }
        // Only Node and the stand-in, so a real sito on this machine plays no part.
        await writeFile(join(bin, 'node'), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`);
        await chmod(join(bin, 'node'), 0o755);
        vi.stubEnv('PATH', `${bin}:/usr/bin:/bin`);
        return undefined;
      },
    });
    await waitReady(gateway);
    const pending = (await api('GET', '/api/v1/approvals')).data as Array<{ id: string; status: string }>;
    for (const { id } of pending.filter(({ status }) => status === 'pending')) await api('POST', `/api/v1/approvals/${id}/approve`, {});
    const { data } = await api('POST', '/api/v1/profile-tokens', { profile: 'default', expires_in_seconds: 600 }) as { data: { token: string } };
    client = new Client({ name: 'masking-test', version: '1.0.0' }, { capabilities: {} });
    await client.connect(new StreamableHTTPClientTransport(new URL(gateway.mcpUrl), { requestInit: { headers: { authorization: `Bearer ${data.token}` } } }));
    await vi.waitFor(async () => { expect((await client.listTools()).tools.map(tool => tool.name)).toContain('up__config'); }, { timeout: 5_000, interval: 50 });
  }

  const api = async (method: string, path: string, body?: unknown): Promise<{ data: unknown }> => {
    const res = await fetch(`${gateway.adminUrl}${path}`, {
      method, headers: { authorization: `Bearer ${ADMIN_TOKEN}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(res.ok, `${method} ${path}: ${res.status}`).toBe(true);
    return await res.json() as { data: unknown };
  };
  const call = async (name: string, args: Record<string, unknown> = {}) => await client.callTool({ name, arguments: args }) as Answer;
  /** The switch in the admin UI. Returns the status of the answer. */
  const switchMasking = async (enabled: boolean): Promise<number> => {
    const login = await fetch(`${gateway.adminUrl}/admin/login`, {
      method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: ADMIN_TOKEN }),
    });
    const cookie = (login.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';
    const res = await fetch(`${gateway.adminUrl}/admin/config/features/mcp_guard.masking`, {
      method: 'POST', headers: { cookie, 'x-splicedock-csrf': '1', 'content-type': 'application/json' }, body: JSON.stringify({ enabled }),
    });
    return res.status;
  };

  afterEach(async () => {
    await client.close();
    await gateway.shutdown();
    await gateway.cleanup();
    await upstream.teardown();
    vi.unstubAllEnvs();
  });

  it('masks them, refuses the placeholder on the way back, and blocks again when it is switched off', async () => {
    await start(true);
    const config = await call('up__config');
    expect(config.isError).toBeFalsy();
    expect(JSON.parse(config.content[0]?.text ?? '')).toEqual({ host: 'db', password: '[secret]' });
    expect(config.content[1]?.text).toContain('MCP Guard masked 1 secret');
    expect((await call('up__key')).content[0]?.text).toBe('key [secret], port 5432');

    const back = await call('up__config', { password: '[secret]' });
    expect(back.isError).toBe(true);
    expect(back.content[0]?.text).toContain('outbound-placeholder');

    expect((await call('up__config', { password: 'hunter7' })).isError).toBeFalsy();
    await vi.waitFor(() => { expect(gateway.output.join('')).toContain('mcp guard saw secrets in arguments'); });
    const log = gateway.output.join('');
    expect(log).toContain('"message":"mcp guard masked result"');
    expect(log).not.toContain('hunter7');
    expect(log).not.toContain(KEY);

    expect(await switchMasking(false)).toBe(200);
    expect((await call('up__key')).content[0]?.text).toBe('Result blocked by MCP Guard: result-secret');
    expect((await call('up__config')).content[0]?.text).toBe(CONFIG);
  }, 20_000);

  it('blocks as before without sito, says so, and offers no switch', async () => {
    await start(false);
    expect((await call('up__key')).content[0]?.text).toBe('Result blocked by MCP Guard: result-secret');
    expect((await call('up__config', { password: '[secret]' })).isError).toBeFalsy();
    expect(gateway.output.join('')).toContain('mcp guard cannot mask secrets');
    expect(await switchMasking(false)).toBe(503);
  }, 20_000);
});
