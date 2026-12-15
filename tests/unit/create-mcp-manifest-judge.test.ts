import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { createMcpManifestJudge } from '../../src/create-mcp-manifest-judge.js';
import { createMcpJudgeCache, MCP_JUDGE_CACHE_SCHEMA } from '../../src/services/database/adapters/mcp-judge-cache.js';
import { sqliteDb } from '../helpers/sqlite.js';

const key = 'fake-bearer-fixture';
const config = { baseUrl: 'https://judge.invalid/v1', model: 'fixture', timeoutMs: 200, maxChars: 2000, apiKey: key };
const criterion = { id: 'misleading', name: 'Misleading', prompt: 'Check the purpose', severity: 'medium', enabled: true } as const;
const subject = {
  manifest: { tools: [{ name: 'tool' }], prompts: [] },
  subjectDigest: 'subject-fixture',
  policy: { enabled: true, required: false, criteria: [criterion], cacheTtlMs: 60_000 },
};
const flags = [{ tool: 'tool', criterion: 'misleading', reason: `${key} ${'x'.repeat(800)}` }];
const reply = (content: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }));

describe('MCP manifest judge', () => {
  it('shares an in-flight verdict across replicas and caches the scrubbed result', async () => {
    const raw = new Database(':memory:');
    try {
      const db = sqliteDb(raw);
      await db.exec(MCP_JUDGE_CACHE_SCHEMA);
      const cache = createMcpJudgeCache(db);
      let now = 0;
      const send = vi.fn(async () => reply({ flags: [...flags, ...flags] }));
      const first = createMcpManifestJudge(async () => config, send, () => now, cache);
      const second = createMcpManifestJudge(async () => config, send, () => now, cache);
      const [a, b] = await Promise.all([first(subject), second(subject)]);
      expect(send).toHaveBeenCalledTimes(1);
      expect(a).toEqual(b);
      expect(a).toHaveLength(1);
      expect(a?.[0].reason).toHaveLength(200);
      expect(a?.[0].reason).toMatch(/^\[redacted\]/u);
      expect(await second(subject)).toEqual(a);
      expect(send).toHaveBeenCalledTimes(1);

      const edited = { ...subject, policy: { ...subject.policy, criteria: [{ ...criterion, prompt: 'New criteria' }] } };
      expect(await second(edited)).toEqual(a);
      expect(send).toHaveBeenCalledTimes(2);
      now += 60_001;
      expect(await first(subject)).toEqual(a);
      expect(send).toHaveBeenCalledTimes(3);
    } finally {
      raw.close();
    }
  });

  it('enforces input bounds and treats malformed and unknown flags as unavailable', async () => {
    const send = vi.fn(async () => reply({ flags: [{ ...flags[0], tool: 'unknown-tool' }] }));
    const judge = createMcpManifestJudge(async () => config, send);
    const long = { ...subject, manifest: { ...subject.manifest, tools: [{ name: 'tool', description: 'x'.repeat(20_000) }] } };
    expect(await judge(long)).toBeUndefined();
    const many = { ...subject, manifest: { ...subject.manifest, tools: Array.from({ length: 65 }, (_, i) => ({ name: `tool-${i}` })) } };
    expect(await judge(many)).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    expect(await judge(subject)).toBeUndefined();
    expect(await judge(subject)).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('limits concurrent requests and collapses the same cache key', async () => {
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    const send = vi.fn(async () => { await ready; return reply({ flags: [] }); });
    const judge = createMcpManifestJudge(async () => config, send);
    const a = judge(subject);
    const same = judge(subject);
    const b = judge({ ...subject, subjectDigest: 'other' });
    expect(await judge({ ...subject, subjectDigest: 'third' })).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(2);
    release();
    expect(await Promise.all([a, same, b])).toEqual([[], [], []]);
  });
});
