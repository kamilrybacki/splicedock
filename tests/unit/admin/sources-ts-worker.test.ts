// Runs the real TypeScript worker module in-process: `self`, importScripts and fetch are
// stubbed with the compiler and lib declarations the gateway serves.
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { collectLibs } from '../../../src/services/admin/adapters/fastify/web/sources/editor-routes.js';
import { contractDeclarations, inferShape } from '../../../src/services/admin/adapters/fastify/web/sources/editor/infer-row.js';
import type { WorkerRequest, WorkerResponse } from '../../../src/services/admin/adapters/fastify/web/sources/editor/virtual-source.js';

type Scope = {
  ts?: unknown;
  importScripts: (...urls: string[]) => void;
  postMessage: (m: WorkerResponse) => void;
  onmessage: ((e: { data: WorkerRequest }) => void) | null;
};

const require = createRequire(import.meta.url);
const messages: WorkerResponse[] = [];
const scope: Scope = {
  importScripts: (url) => {
    expect(url).toBe('/admin/sources-ts/typescript.js');
    scope.ts = require('typescript');
  },
  postMessage: (m) => { messages.push(m); },
  onmessage: null,
};

function send(data: WorkerRequest): void {
  scope.onmessage!({ data });
}

async function next(type: WorkerResponse['type']): Promise<WorkerResponse> {
  for (let i = 0; i < 400; i += 1) {
    const at = messages.findIndex(m => m.type === type);
    if (at >= 0) return messages.splice(at, 1)[0]!;
    await new Promise(r => setTimeout(r, 25));
  }
  throw new Error(`no ${type} message`);
}

const SAMPLE = [{ domain: 'evil.example', score: 9, tags: ['c2'] }, { domain: 'bad.example', score: 3 }];

describe('sources TypeScript worker', () => {
  beforeAll(async () => {
    const libs = await collectLibs(dirname(require.resolve('typescript/lib/typescript.js')));
    vi.stubGlobal('self', scope);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(libs), { status: 200 })));
    await import('../../../src/services/admin/adapters/fastify/web/sources/editor/ts-worker.js');
    send({ type: 'init', libsUrl: '/admin/sources-ts/libs.json' });
    expect(await next('ready')).toEqual({ type: 'ready' });
  }, 30_000);

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  function update(source: string, mode: 'process' | 'classify' = 'process'): void {
    send({ type: 'update', source, mode, declarations: contractDeclarations(inferShape(SAMPLE), ['severity']) });
  }

  it('reports no diagnostics for a correct processor', async () => {
    update("export function process(row) {\n  return { kind: 'host', value: row.domain, label: row.score > 5 ? 'malicious' : 'suspicious' };\n}\n");
    send({ type: 'diagnose', id: 1 });
    expect(await next('diagnostics')).toEqual({ type: 'diagnostics', id: 1, items: [] });
  }, 30_000);

  it('flags an unknown row field at its real position', async () => {
    const source = "function process(row) {\n  return { kind: 'host', value: row.domian };\n}\n";
    update(source);
    send({ type: 'diagnose', id: 2 });
    const res = await next('diagnostics');
    if (res.type !== 'diagnostics') throw new Error('unexpected');
    const err = res.items.find(d => d.severity === 'error');
    expect(err?.message).toContain('domian');
    expect(source.slice(err!.from, err!.to)).toBe('domian');
  }, 30_000);

  it('reports a bad label where it is returned', async () => {
    const source = "function classify(record) {\n  return 'evil';\n}\n";
    update(source, 'classify');
    send({ type: 'diagnose', id: 3 });
    const res = await next('diagnostics');
    if (res.type !== 'diagnostics') throw new Error('unexpected');
    const err = res.items.find(d => d.severity === 'error');
    expect(err?.message).toContain('"evil"');
    expect(source.slice(err!.from, err!.to)).toBe('return');
  }, 30_000);

  it('warns on the function name when an annotated signature breaks the contract', async () => {
    update('function classify(record: number): string {\n  return "x";\n}\n', 'classify');
    send({ type: 'diagnose', id: 7 });
    const res = await next('diagnostics');
    if (res.type !== 'diagnostics') throw new Error('unexpected');
    const warning = res.items.find(d => d.severity === 'warning');
    expect(warning?.message).toMatch(/^Does not match the contract/);
    expect(warning).toMatchObject({ from: 9, to: 17 });
  }, 30_000);

  it('completes row fields from the sample and hovers with types', async () => {
    const source = 'function process(row) {\n  const d = row.domain;\n  return row.\n}\n';
    update(source);
    const pos = source.indexOf('row.\n') + 4;
    send({ type: 'complete', id: 4, pos });
    const res = await next('completions');
    if (res.type !== 'completions') throw new Error('unexpected');
    expect(res.from).toBe(pos);
    expect(res.items.map(i => i.label)).toEqual(expect.arrayContaining(['domain', 'score', 'tags']));
    send({ type: 'hover', id: 5, pos: source.indexOf('domain') + 1 });
    const hover = await next('hover');
    if (hover.type !== 'hover') throw new Error('unexpected');
    expect(hover.text).toContain('domain: string');
  }, 30_000);

  it('reports a wrong literal inside the function, not only on its name', async () => {
    const source = "function process(row) {\n  return { kind: 'hots', value: row.domain };\n}\n";
    update(source);
    send({ type: 'diagnose', id: 6 });
    const res = await next('diagnostics');
    if (res.type !== 'diagnostics') throw new Error('unexpected');
    const err = res.items.find(d => d.severity === 'error');
    expect(err).toBeDefined();
    expect(err!.message).toContain('"hots"');
  }, 30_000);
});
