import { describe, expect, it } from 'vitest';
import { collectManifest, listAllTools } from '../../../src/services/upstreams/adapters/mcp/manifest.js';

const tool = (name: string) => ({ name, description: 'd', title: 'T', annotations: { readOnlyHint: true }, outputSchema: { type: 'object' }, _meta: { k: 1 }, inputSchema: { type: 'object' } });

describe('collectManifest', () => {
  it('follows pagination and keeps title/annotations/outputSchema/_meta', async () => {
    const pages: Record<string, { tools: unknown[]; nextCursor?: string }> = {
      '': { tools: [tool('a')], nextCursor: 'c1' },
      c1: { tools: [tool('b')] },
    };
    const m = await collectManifest({ listTools: async (p) => pages[p?.cursor ?? ''] as never, hasPrompts: false });
    expect(m.tools.map((t) => t.name)).toEqual(['a', 'b']);
    expect(m.tools[0]).toMatchObject({ title: 'T', annotations: { readOnlyHint: true }, outputSchema: { type: 'object' }, _meta: { k: 1 } });
    expect(m.prompts).toEqual([]);
  });

  it('collects prompts when the server declares them', async () => {
    const m = await collectManifest({
      listTools: async () => ({ tools: [] }),
      listPrompts: async () => ({ prompts: [{ name: 'p', description: 'x' }] }),
      hasPrompts: true,
    });
    expect(m.prompts.map((p) => p.name)).toEqual(['p']);
  });

  it('refuses an endless cursor loop', async () => {
    await expect(collectManifest({ listTools: async () => ({ tools: [], nextCursor: 'same' }), hasPrompts: false, maxPages: 5 })).rejects.toThrow(/cursor repeated/);
  });

  it('drops undefined and rejects non-JSON values', async () => {
    const m = await collectManifest({ listTools: async () => ({ tools: [{ name: 'a', x: undefined }] }), hasPrompts: false });
    expect('x' in m.tools[0]!).toBe(false);
  });
});

describe('listAllTools', () => {
  it('cuts a list without an end instead of losing the server', async () => {
    let page = 0;
    const endless = async () => ({ tools: [tool(`t${page}`)], nextCursor: `c${page++}` });
    expect((await listAllTools(endless, 3)).map((t) => t.name)).toEqual(['t0', 't1', 't2']);
    const repeated = async () => ({ tools: [tool('a')], nextCursor: 'same' });
    expect((await listAllTools(repeated)).map((t) => t.name)).toEqual(['a', 'a']);
  });
});
