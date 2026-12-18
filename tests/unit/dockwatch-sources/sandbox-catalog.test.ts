import { describe, expect, it } from 'vitest';
import { sandboxHints, type SandboxHintRule } from '../../../src/services/dockwatch-sources/sandbox-catalog.js';

function rules(source: string): Array<[SandboxHintRule, string]> {
  return sandboxHints(source).map(h => [h.rule, source.slice(h.from, h.to)]);
}

describe('sandboxHints', () => {
  it('flags globals the sandbox does not have', () => {
    expect(rules('function process(row) { console.log(row); fetch(row.url); return []; }')).toEqual([
      ['missing-global', 'fetch'],
    ]);
    expect(rules('const t = setTimeout(() => 1, 5); const b = atob(x); const c = Buffer.from(x);')).toEqual([
      ['missing-global', 'setTimeout'],
      ['missing-global', 'Buffer'],
    ]);
    expect(rules('const e = new TextEncoder(); const h = dw.host(row.url); const u = new URL(h);')).toEqual([]);
  });

  it('does not flag properties, object keys, strings, comments or declared names', () => {
    expect(rules([
      'function process(row) {',
      '  // console.log(row)',
      '  /* fetch(row) */',
      '  const s = "console fetch";',
      '  const t = `setTimeout`;',
      '  const o = { fetch: row.console, crypto: 1 };',
      '  return [row.performance];',
      '}',
    ].join('\n'))).toEqual([]);
    expect(rules('function process(row) { const console = { log() {} }; console.log(1); return []; }')).toEqual([]);
    expect(rules('function process(fetch) { return fetch; }')).toEqual([]);
  });

  it('marks non-deterministic calls as info', () => {
    const source = 'const a = Math.random(); const b = Date.now(); const c = new Date(); const d = Date();';
    expect(rules(source)).toEqual([
      ['nondeterministic', 'Math.random'],
      ['nondeterministic', 'Date.now'],
      ['nondeterministic', 'new Date'],
      ['nondeterministic', 'Date'],
    ]);
    expect(sandboxHints(source).every(h => h.severity === 'info')).toBe(true);
  });

  it('allows deterministic Date and Math use', () => {
    expect(rules('const a = new Date(row.ts); const b = Date.parse(row.ts); const c = Math.max(1, 2); const d = new Date(0);')).toEqual([]);
  });

  it('warns on async and await', () => {
    expect(rules('async function process(row) { return await row; }')).toEqual([
      ['async', 'async'],
      ['async', 'await'],
    ]);
    expect(rules('const f = async (x) => x;')).toEqual([['async', 'async']]);
    expect(rules('const o = { async: 1 }; const v = row.await;')).toEqual([]);
  });

  it('uses fixed messages that never echo the source', () => {
    const marker = 'SECRET_MARKER';
    const hints = sandboxHints(`function process(${marker}) { console.log(${marker}); return Math.random(); }`);
    expect(hints.length).toBeGreaterThan(0);
    for (const h of hints) expect(h.message).not.toContain(marker);
  });
});
