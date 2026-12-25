// MCP skills client adapter (SEP-2640 / io.modelcontextprotocol/skills).
//
// The client reads skills from an upstream MCP server through the same driver
// that serves tools. These tests fake the SDK client and the driver host: no
// network. They pin the capability gate, the `skills/list` pagination, the
// `resources/read` decoding, and that upstream failures surface as a typed
// error rather than an empty catalog.

import { describe, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { ServerCapabilities } from '@modelcontextprotocol/sdk/types.js';
import {
  SKILLS_EXTENSION_ID,
  UpstreamSkillsError,
} from '../../../src/contracts/outbound/upstreams/skills.js';
import {
  createUpstreamSkillClient,
  skillsClientCapabilities,
  type McpSkillHost,
} from '../../../src/services/upstreams/adapters/mcp/skills.js';

const dec = (value: Uint8Array): string => new TextDecoder().decode(value);

type FakeClient = Pick<Client, 'request' | 'readResource'>;

function hostFor(client: FakeClient, capabilities: ServerCapabilities | undefined): McpSkillHost {
  return {
    getServerCapabilities: () => capabilities,
    runWithClient: async <T>(fn: (value: Client) => Promise<T>): Promise<T> =>
      fn(client as unknown as Client),
  };
}

function extensionCapabilities(): ServerCapabilities {
  return { experimental: { [SKILLS_EXTENSION_ID]: {} } };
}

describe('skillsClientCapabilities', () => {
  it('declares the extension under both extensions and experimental', () => {
    expect(skillsClientCapabilities()).toEqual({
      extensions: { [SKILLS_EXTENSION_ID]: {} },
      experimental: { [SKILLS_EXTENSION_ID]: {} },
    });
  });
});

describe('McpUpstreamSkillClient capability negotiation', () => {
  // SEP-2640 servers declare the extension under `capabilities.extensions`;
  // older ones under `capabilities.experimental`. Both must be honoured.
  const specCapabilities: ServerCapabilities = {
    tools: { listChanged: false },
    resources: {},
    extensions: { [SKILLS_EXTENSION_ID]: { directoryRead: false } },
  };

  it('supports an upstream that declares the extension under extensions', () => {
    const client = createUpstreamSkillClient(
      hostFor({ request: vi.fn(), readResource: vi.fn() }, specCapabilities),
      'upstream',
    );
    expect(client.supportsSkills()).toBe(true);
  });

  it('lists skills from an upstream that declares the extension under extensions', async () => {
    const request = vi.fn().mockResolvedValue({
      skills: [{ uri: 'skill://design-element-widget/SKILL.md' }],
    });
    const client = createUpstreamSkillClient(
      hostFor({ request, readResource: vi.fn() }, specCapabilities),
      'stylemanach',
    );
    await expect(client.listSkills()).resolves.toEqual([
      { uri: 'skill://design-element-widget/SKILL.md', resources: [] },
    ]);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does not support an upstream that declares neither location', async () => {
    const request = vi.fn();
    const client = createUpstreamSkillClient(
      hostFor({ request, readResource: vi.fn() }, { tools: {}, extensions: { 'other/ext': {} } }),
      'upstream',
    );
    expect(client.supportsSkills()).toBe(false);
    await expect(client.listSkills()).resolves.toEqual([]);
    expect(request).not.toHaveBeenCalled();
  });
});

describe('McpUpstreamSkillClient.supportsSkills', () => {
  it('is false when the upstream did not advertise the extension', () => {
    const client = createUpstreamSkillClient(
      hostFor({ request: vi.fn(), readResource: vi.fn() }, { resources: {} }),
      'upstream',
    );
    expect(client.supportsSkills()).toBe(false);
  });

  it('is true when the extension is advertised', () => {
    const client = createUpstreamSkillClient(
      hostFor({ request: vi.fn(), readResource: vi.fn() }, extensionCapabilities()),
      'upstream',
    );
    expect(client.supportsSkills()).toBe(true);
  });
});

describe('McpUpstreamSkillClient.listSkills', () => {
  it('returns an empty list without calling skills/list when unsupported', async () => {
    const request = vi.fn();
    const client = createUpstreamSkillClient(
      hostFor({ request, readResource: vi.fn() }, { resources: {} }),
      'upstream',
    );

    expect(await client.listSkills()).toEqual([]);
    expect(request).not.toHaveBeenCalled();
  });

  it('pages through skills/list and keeps the resource URIs', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({
        skills: [
          {
            uri: 'skill://acme/refunds/SKILL.md',
            resources: [
              { uri: 'skill://acme/refunds/SKILL.md', digest: 'sha256:ignored', size: 1 },
              { uri: 'skill://acme/refunds/references/a.md' },
            ],
          },
        ],
        nextCursor: 'page-2',
      })
      .mockResolvedValueOnce({
        skills: [
          {
            uri: 'skill://beta/SKILL.md',
            resources: [{ uri: 'skill://beta/SKILL.md' }],
          },
        ],
      });
    const client = createUpstreamSkillClient(
      hostFor({ request, readResource: vi.fn() }, extensionCapabilities()),
      'upstream',
    );

    const skills = await client.listSkills();

    expect(skills).toEqual([
      {
        uri: 'skill://acme/refunds/SKILL.md',
        resources: [
          { uri: 'skill://acme/refunds/SKILL.md' },
          { uri: 'skill://acme/refunds/references/a.md' },
        ],
      },
      { uri: 'skill://beta/SKILL.md', resources: [{ uri: 'skill://beta/SKILL.md' }] },
    ]);
    expect(request).toHaveBeenNthCalledWith(
      1,
      { method: 'skills/list', params: {} },
      expect.anything(),
    );
    expect(request).toHaveBeenNthCalledWith(
      2,
      { method: 'skills/list', params: { cursor: 'page-2' } },
      expect.anything(),
    );
  });

  it.each([
    ['repeats a cursor', () => 'same'],
    ['never ends the list', (page: number) => `page-${page}`],
  ])('gives up on an upstream that %s', async (_, cursor) => {
    let page = 0;
    const request = vi.fn(async () => ({ skills: [], nextCursor: cursor(++page) }));
    const client = createUpstreamSkillClient(
      hostFor({ request: request as never, readResource: vi.fn() }, extensionCapabilities()),
      'upstream',
    );
    await expect(client.listSkills()).rejects.toThrow("upstream 'upstream' failed to list skills: the list of skills has no end");
    expect(request.mock.calls.length).toBeLessThanOrEqual(50);
  });

  it('wraps an upstream failure in UpstreamSkillsError', async () => {
    const request = vi.fn().mockRejectedValue(new Error('upstream exploded'));
    const client = createUpstreamSkillClient(
      hostFor({ request, readResource: vi.fn() }, extensionCapabilities()),
      'upstream',
    );

    await expect(client.listSkills()).rejects.toBeInstanceOf(UpstreamSkillsError);
  });
});

describe('McpUpstreamSkillClient.readSkillFile', () => {
  it('decodes a text resource as UTF-8 bytes', async () => {
    const readResource = vi.fn().mockResolvedValue({
      contents: [{ uri: 'skill://a/SKILL.md', mimeType: 'text/markdown', text: 'hello' }],
    });
    const client = createUpstreamSkillClient(
      hostFor({ request: vi.fn(), readResource }, extensionCapabilities()),
      'upstream',
    );

    expect(dec(await client.readSkillFile('skill://a/SKILL.md'))).toBe('hello');
    expect(readResource).toHaveBeenCalledWith({ uri: 'skill://a/SKILL.md' });
  });

  it('decodes a blob resource from base64', async () => {
    const raw = Uint8Array.from([0, 255, 128, 10]);
    const readResource = vi.fn().mockResolvedValue({
      contents: [{ uri: 'skill://a/blob.bin', blob: Buffer.from(raw).toString('base64') }],
    });
    const client = createUpstreamSkillClient(
      hostFor({ request: vi.fn(), readResource }, extensionCapabilities()),
      'upstream',
    );

    expect(await client.readSkillFile('skill://a/blob.bin')).toEqual(raw);
  });

  it('wraps a read failure in UpstreamSkillsError', async () => {
    const readResource = vi.fn().mockRejectedValue(new Error('resource gone'));
    const client = createUpstreamSkillClient(
      hostFor({ request: vi.fn(), readResource }, extensionCapabilities()),
      'upstream',
    );

    await expect(client.readSkillFile('skill://a/SKILL.md')).rejects.toBeInstanceOf(UpstreamSkillsError);
  });
});
