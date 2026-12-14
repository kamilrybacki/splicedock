import { describe, expect, it } from 'vitest';
import { projectEntry } from '../../../src/services/mcp-guard/projection.js';

describe('projectEntry', () => {
  const http = { tool: 'a__b', url: 'https://x.test/p?token=SECRET', method: 'POST' as const, body: '{"b":1,"a":2}' };

  it('drops query string and raw body, keeping a digest', () => {
    const p = projectEntry(http, 'preview', 0);
    expect(p).toMatchObject({ kind: 'http', method: 'POST', target: 'https://x.test/p', phase: 'preview', seq: 0 });
    expect(JSON.stringify(p)).not.toContain('SECRET');
    expect(p.bodyDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is reproducible and body key order does not matter', () => {
    const a = projectEntry(http, 'live', 1);
    const b = projectEntry({ ...http, body: '{"a":2,"b":1}' }, 'live', 1);
    expect(a).toEqual(b);
  });

  it('projects operations without raw arguments', () => {
    const p = projectEntry({ tool: 't', driver: 'mcp_proxy', url: 'https://u.test/mcp?k=1', method: 'tools/call',
      params: { name: 'n', arguments: { secret: 'sk-abc' } } }, 'preview', 2);
    expect(p).toMatchObject({ kind: 'operation', target: 'https://u.test/mcp', method: 'tools/call' });
    expect(JSON.stringify(p)).not.toContain('sk-abc');
  });

  it('projects cli operations by command only', () => {
    const p = projectEntry({ tool: 't', driver: 'cli', command: 'node', argv: ['--tok', 'z'], cwd: '/' }, 'preview', 0);
    expect(p).toMatchObject({ kind: 'operation', target: 'node' });
    expect(JSON.stringify(p)).not.toContain('"z"');
  });
});
