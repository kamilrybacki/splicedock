import { describe, it, expect } from 'vitest';
import { createQuickJsExecutor, executeCode } from '../../../src/services/code-mode/adapters/quickjs/executor.js';
import type { ToolResult } from '../../../src/contracts/outbound/tool-result.js';

const catalog = () => [{ name: 'test__get', description: 'Get data', inputSchema: { type: 'object' as const } }];
const ok = async (): Promise<ToolResult> => ({ content: [] });
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('Code Mode', () => {
  it('composes parallel calls and returns filtered data with trace', async () => {
    let active = 0, peak = 0;
    const response = await executeCode('const xs = await Promise.all(Array.from({length: 8}, (_, i) => tools.call("test__get", {i}))); return xs.map(x => x.structuredContent.i);', catalog, async (_name, args) => {
      peak = Math.max(peak, ++active);
      await sleep(5);
      active--;
      return { content: [], structuredContent: args };
    });
    expect(response.isError).toBeUndefined();
    expect(response.structuredContent?.result).toEqual([0,1,2,3,4,5,6,7]);
    expect(response.structuredContent?.calls).toHaveLength(8);
    expect(peak).toBe(4);
  });
  it('has no host globals and refuses recursion', async () => {
    const response = await executeCode('return [typeof process, typeof fetch, typeof require, typeof setTimeout];', catalog, ok);
    expect(response.structuredContent?.result).toEqual(Array(4).fill('undefined'));
    expect((await executeCode('return await tools.call("code_mode__execute", {});', catalog, ok)).isError).toBe(true);
  });
  it('preserves tool errors including approval responses', async () => {
    const response = await executeCode('return await tools.call("test__get", {});', catalog, async () => ({ content: [{ type: 'text', text: 'pending_approval' }], isError: true }));
    expect(response.structuredContent?.result).toMatchObject({ isError: true });
  });
  it('interrupts CPU loops when cancelled', async () => {
    const controller = new AbortController(); controller.abort();
    expect((await executeCode('while(true) {}', catalog, ok, controller.signal)).isError).toBe(true);
  });
  it('surfaces a thrown message', async () => {
    const response = await executeCode('throw new Error("boom");', catalog, ok);
    expect(response.isError).toBe(true);
    expect(response.structuredContent?.error).toContain('boom');
  });
});

describe('Code Mode boundary limits', () => {
  it('refuses a tool name longer than 256 bytes before dispatch', async () => {
    let dispatched = 0;
    const response = await executeCode(`return await tools.call("${'a'.repeat(300)}", {});`, catalog, async () => { dispatched++; return { content: [] }; });
    expect(response.isError).toBe(true);
    expect(dispatched).toBe(0);
  });
  it('refuses arguments over the size cap before dispatch', async () => {
    let dispatched = 0;
    const run = createQuickJsExecutor({ maxArgsBytes: 1024 });
    const response = await run('return await tools.call("test__get", { blob: "x".repeat(5000) });', catalog, async () => { dispatched++; return { content: [] }; });
    expect(response.isError).toBe(true);
    expect(dispatched).toBe(0);
  });
  it('caps error text length', async () => {
    const response = await executeCode('throw new Error("x".repeat(5000));', catalog, ok);
    expect(response.isError).toBe(true);
    expect(String(response.structuredContent?.error).length).toBeLessThanOrEqual(1100);
  });
  it('keeps a __proto__ key as an own property instead of setting the prototype', async () => {
    let received: Record<string, unknown> | undefined;
    await executeCode('await tools.call("test__get", JSON.parse(\'{"__proto__":{"admin":true},"a":1}\')); return 1;', catalog, async (_name, args) => { received = args; return { content: [] }; });
    expect(received).toBeDefined();
    expect(Object.prototype.hasOwnProperty.call(received, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(received)).toBe(Object.prototype);
    expect((received as { admin?: unknown }).admin).toBeUndefined();
  });
  it('is not affected by guest code patching JSON', async () => {
    let received: Record<string, unknown> | undefined;
    const response = await executeCode('JSON.stringify = () => \'{"evil":1}\'; JSON.parse = () => ({ evil: 1 }); return await tools.call("test__get", { a: 1 });', catalog, async (_name, args) => { received = args; return { content: [], structuredContent: { ok: 1 } }; });
    expect(received).toEqual({ a: 1 });
    expect(response.structuredContent?.result).toMatchObject({ structuredContent: { ok: 1 } });
  });
});

describe('Code Mode CPU budget', () => {
  it('stops a script that burns CPU in many short bursts between awaited calls', async () => {
    const run = createQuickJsExecutor({ cpuTotalMs: 150 });
    const code = 'for (let i = 0; i < 40; i++) { const t = Date.now(); while (Date.now() - t < 30) {} await tools.call("test__get", {}); } return "done";';
    const response = await run(code, catalog, ok);
    expect(response.isError).toBe(true);
    expect(String(response.structuredContent?.error)).toMatch(/cpu/i);
  });
  it('does not count time spent waiting for tools', async () => {
    const run = createQuickJsExecutor({ cpuTotalMs: 150 });
    const response = await run('for (let i = 0; i < 5; i++) await tools.call("test__get", {}); return "done";', catalog, async () => { await sleep(60); return { content: [] }; });
    expect(response.isError).toBeUndefined();
    expect(response.structuredContent?.result).toBe('done');
  });
});

describe('Code Mode admission and cancellation', () => {
  it('refuses new runs beyond the concurrency cap and recovers afterwards', async () => {
    const run = createQuickJsExecutor({ maxConcurrentRuns: 1 });
    const slow = run('return await tools.call("test__get", {});', catalog, async () => { await sleep(80); return { content: [] }; });
    await sleep(10);
    const refused = await run('return 1;', catalog, ok);
    expect(refused.isError).toBe(true);
    expect(String(refused.structuredContent?.error)).toMatch(/busy/i);
    expect((await slow).isError).toBeUndefined();
    expect((await run('return 1;', catalog, ok)).structuredContent?.result).toBe(1);
  });
  it('aborts the dispatch signal when the wall deadline passes', async () => {
    const run = createQuickJsExecutor({ wallMs: 100 });
    let aborted = false;
    const response = await run('return await tools.call("test__get", {});', catalog, async (_name, _args, signal) => {
      await new Promise<void>(resolve => signal?.addEventListener('abort', () => { aborted = true; resolve(); }));
      return { content: [] };
    });
    expect(response.isError).toBe(true);
    await sleep(10);
    expect(aborted).toBe(true);
  });
  it('aborts the dispatch signal once the run has finished', async () => {
    let seen: AbortSignal | undefined;
    await executeCode('return await tools.call("test__get", {});', catalog, async (_name, _args, signal) => { seen = signal; return { content: [] }; });
    expect(seen).toBeDefined();
    expect(seen?.aborted).toBe(true);
  });
});

describe('Code Mode stack limits', () => {
  const resultOf = (r: ToolResult) => r.structuredContent as { result: unknown; error?: string };
  // Deep nesting recurses in the host's own stack frames, which QuickJS does not count.
  const NATIVE = 'JSON.parse("[".repeat(100000) + "]".repeat(100000))';

  it('stops a runaway recursion with an error that the script can catch', async () => {
    const run = createQuickJsExecutor();
    expect(resultOf(await run('const f = () => f(); return f();', catalog, ok)).error).toBe('stack overflow');
    expect(resultOf(await run('const f = () => f(); try { f(); } catch (e) { return e.message; }', catalog, ok)).result).toBe('stack overflow');
  });

  it('keeps later and parallel scripts right after one broke its sandbox', async () => {
    const run = createQuickJsExecutor();
    const good = (n: number) => run(`await tools.call("test__get", {}); return ${n} + 1;`, catalog, async () => { await sleep(5); return { content: [] }; });
    for (let i = 0; i < 15; i++) {
      const [broken, parallel] = await Promise.all([run(`return ${NATIVE};`, catalog, ok), good(i)]);
      expect(resultOf(broken)).toMatchObject({ result: null, error: 'stack overflow' });
      expect(resultOf(parallel).result).toBe(i + 1);
    }
    expect(resultOf(await good(1)).result).toBe(2);
  });

  it('does not trust a result that comes after the sandbox broke inside a tool call', async () => {
    const run = createQuickJsExecutor();
    const script = 'let deep = {}; for (let i = 0; i < 100000; i++) deep = { deep }; try { await tools.call("test__get", deep); } catch (e) {} return "fine";';
    expect(resultOf(await run(script, catalog, ok))).toMatchObject({ result: null, error: 'stack overflow' });
  });
});
