import { describe, expect, it } from 'vitest';
import { compileClassifier, transpileClassifier } from '../../../src/services/dockwatch-sources/adapters/transpile.js';
import {
  createClassifierSandbox, createProcessorSandbox, type ClassifierSandbox, type SandboxLimits,
} from '../../../src/services/dockwatch-sources/adapters/sandbox.js';
import { SandboxBrokenError } from '../../../src/services/dockwatch-sources/processor-results.js';

async function sandboxFor(source: string, limits?: SandboxLimits): Promise<ClassifierSandbox> {
  const transpiled = transpileClassifier(source);
  if (!transpiled.ok) throw new Error(transpiled.error);
  return createClassifierSandbox(transpiled.js, limits);
}

const ECHO = 'function classify(record) { return record.label; }';

describe('transpileClassifier', () => {
  it('accepts an exported function and strips export', () => {
    const result = transpileClassifier('export function classify(record) { return "ignore"; }');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.js).not.toMatch(/\bexport\b/);
  });

  it('accepts a plain function', () => {
    expect(transpileClassifier(ECHO).ok).toBe(true);
  });

  it('strips TypeScript type annotations', () => {
    const result = transpileClassifier('function classify(r: { value: string }): string { return "malicious"; }');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.js).not.toContain(': string');
      expect(result.js).not.toContain(': { value');
    }
  });

  it('rejects imports', () => {
    const cases = [
      "import x from 'y'; function classify() { return 'ignore'; }",
      "function classify() { return require('y'); }",
      "function classify() { return import('y'); }",
      "export { x } from 'y'; function classify() { return 'ignore'; }",
    ];
    for (const source of cases) {
      const result = transpileClassifier(source);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toBe('imports are not allowed');
    }
  });

  it('rejects a missing classify function', () => {
    const result = transpileClassifier('function other() { return "ignore"; }');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('classify function missing');
  });

  it('rejects an oversized source without echoing it', () => {
    const marker = 'MARKER_SHOULD_NOT_APPEAR';
    const source = `/*${marker}*/${'x'.repeat(20_001)}`;
    const result = transpileClassifier(source);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe('too large');
      expect(result.error).not.toContain(marker);
    }
  });

  it('reports a syntax error without echoing source', () => {
    const marker = 'function classify(secretMarker {';
    const result = transpileClassifier(marker);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe('syntax error');
      expect(result.error).not.toContain('secretMarker');
    }
  });

  it('reports a non-string record type check as fixed text', () => {
    const result = transpileClassifier('function classify(record) { return 42; }');
    expect(result.ok).toBe(true);
  });
});

describe('compileClassifier', () => {
  it('returns a working sandbox for valid source', async () => {
    const compiled = await compileClassifier(ECHO);
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      expect(compiled.sandbox.classify({ label: 'malicious' })).toBe('malicious');
      compiled.sandbox.dispose();
    }
  });

  it('returns a fixed error for invalid source', async () => {
    const compiled = await compileClassifier('function nope() {}');
    expect(compiled.ok).toBe(false);
    if (!compiled.ok) expect(compiled.error).toBe('classify function missing');
  });
});

describe('createClassifierSandbox labels', () => {
  it('returns each valid label', async () => {
    const sandbox = await sandboxFor(ECHO);
    try {
      for (const label of ['ignore', 'informational', 'suspicious', 'malicious', 'unknown'] as const) {
        expect(sandbox.classify({ label })).toBe(label);
      }
    } finally {
      sandbox.dispose();
    }
  });

  it('maps invalid return values to unknown', async () => {
    const source =
      'function classify(r) { if (r.kind === "number") return 42; if (r.kind === "object") return { label: "malicious" }; return "safe"; }';
    const sandbox = await sandboxFor(source);
    try {
      expect(sandbox.classify({ kind: 'number' })).toBe('unknown');
      expect(sandbox.classify({ kind: 'object' })).toBe('unknown');
      expect(sandbox.classify({ kind: 'string' })).toBe('unknown');
    } finally {
      sandbox.dispose();
    }
  });

  it('maps a throw to unknown and keeps working', async () => {
    const source = 'function classify(r) { if (r.boom) throw new Error("x"); return "informational"; }';
    const sandbox = await sandboxFor(source);
    try {
      expect(sandbox.classify({ boom: true })).toBe('unknown');
      expect(sandbox.classify({ boom: false })).toBe('informational');
    } finally {
      sandbox.dispose();
    }
  });

  it('never echoes record or source in a thrown classifier', async () => {
    const record = { secret: 'RECORD_MARKER_XYZ' };
    const source = 'function classify(r) { throw new Error(r.secret + " SOURCE_MARKER"); }';
    const sandbox = await sandboxFor(source);
    try {
      expect(() => sandbox.classify(record)).not.toThrow();
      expect(sandbox.classify(record)).toBe('unknown');
    } finally {
      sandbox.dispose();
    }
  });
});

describe('createClassifierSandbox timeouts and budgets', () => {
  it('times out an infinite loop and later records still classify', async () => {
    const source = 'function classify(r) { if (r.loop) { while (true) {} } return "malicious"; }';
    const sandbox = await sandboxFor(source, { perRecordMs: 25, totalMs: 5000 });
    try {
      const started = Date.now();
      expect(sandbox.classify({ loop: true })).toBe('unknown');
      expect(Date.now() - started).toBeLessThan(1000);
      expect(sandbox.classify({ loop: false })).toBe('malicious');
      expect(sandbox.stats().timeouts).toBeGreaterThanOrEqual(1);
    } finally {
      sandbox.dispose();
    }
  });

  it('exhausts the total budget so later calls are unknown', async () => {
    const sandbox = await sandboxFor('function classify() { while (true) {} }', { perRecordMs: 500, totalMs: 30 });
    try {
      expect(sandbox.classify({})).toBe('unknown');
      const started = Date.now();
      expect(sandbox.classify({})).toBe('unknown');
      expect(sandbox.classify({})).toBe('unknown');
      expect(Date.now() - started).toBeLessThan(100);
    } finally {
      sandbox.dispose();
    }
  });
});

describe('createClassifierSandbox memory', () => {
  it('survives a memory bomb and keeps classifying', async () => {
    const source =
      'function classify(r) { if (r.bomb === "array") { var a = []; while (true) { a.push(new Array(1000).fill("x")); } } ' +
      'if (r.bomb === "string") { let s = "x"; while (true) { s = s + s; } } return "suspicious"; }';
    const sandbox = await sandboxFor(source, { memoryBytes: 1024 * 1024, perRecordMs: 2000, totalMs: 20000 });
    try {
      expect(sandbox.classify({ bomb: 'array' })).toBe('unknown');
      expect(sandbox.classify({ bomb: 'string' })).toBe('unknown');
      expect(sandbox.classify({ bomb: 'none' })).toBe('suspicious');
    } finally {
      sandbox.dispose();
    }
  });
});

describe('stack limits', () => {
  const GOOD = 'function classify() { return "malicious"; }';
  // Recurses in the host's own stack frames, which QuickJS does not count.
  const NATIVE = 'JSON.parse("[".repeat(100000) + "]".repeat(100000));';

  it('skips only the row in which a script recurses without end', async () => {
    const sandbox = await sandboxFor('function classify(r) { const f = () => f(); return r.deep ? f() : "malicious"; }');
    for (let i = 0; i < 20; i += 1) expect(sandbox.classify({ deep: true })).toBe('unknown');
    expect(sandbox.classify({})).toBe('malicious');
    sandbox.dispose();
  });

  it('keeps every other source right after a script broke its own sandbox', async () => {
    for (let i = 0; i < 15; i += 1) {
      const bad = await sandboxFor(`function classify() { ${NATIVE} return "ignore"; }`);
      const parallel = await sandboxFor(GOOD);
      expect(() => bad.classify({})).toThrow(SandboxBrokenError);
      expect(parallel.classify({})).toBe('malicious');
      bad.dispose();
      parallel.dispose();
      const later = await sandboxFor(GOOD);
      expect(later.classify({})).toBe('malicious');
      later.dispose();
    }
  });

  it('gives no more answers from a broken sandbox', async () => {
    const classifier = await sandboxFor(`function classify(r) { if (r.deep) ${NATIVE} return "malicious"; }`);
    expect(classifier.classify({})).toBe('malicious');
    expect(() => classifier.classify({ deep: true })).toThrow(SandboxBrokenError);
    expect(() => classifier.classify({})).toThrow(SandboxBrokenError);
    classifier.dispose();

    const processor = await createProcessorSandbox(`function process(r) { if (r.deep) ${NATIVE} return []; }`);
    expect(processor.inspect({}).outcome).toBe('ok');
    expect(() => processor.process({ deep: true })).toThrow(SandboxBrokenError);
    expect(() => processor.inspect({})).toThrow(SandboxBrokenError);
    processor.dispose();
  });
});

describe('createClassifierSandbox isolation', () => {
  it('has no host globals available', async () => {
    const source = [
      'function classify() {',
      '  var names = ["fetch", "process", "require", "XMLHttpRequest", "setTimeout"];',
      '  for (var i = 0; i < names.length; i += 1) {',
      '    if (typeof globalThis[names[i]] !== "undefined") return "malicious";',
      '  }',
      '  if (typeof globalThis.process !== "undefined") return "malicious";',
      '  return "informational";',
      '}',
    ].join('\n');
    const sandbox = await sandboxFor(source);
    try {
      expect(sandbox.classify({})).toBe('informational');
    } finally {
      sandbox.dispose();
    }
  });

  it('does not let prototype pollution reach the host', async () => {
    const source = 'function classify() { Object.prototype.polluted = "yes"; Array.prototype.bad = 1; return "ignore"; }';
    const sandbox = await sandboxFor(source);
    try {
      expect(sandbox.classify({})).toBe('ignore');
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(([] as unknown as Record<string, unknown>).bad).toBeUndefined();
    } finally {
      sandbox.dispose();
    }
  });
});

describe('createClassifierSandbox record limits', () => {
  it('maps an oversized record to unknown', async () => {
    const sandbox = await sandboxFor(ECHO);
    try {
      expect(sandbox.classify({ label: 'x'.repeat(20_000) })).toBe('unknown');
    } finally {
      sandbox.dispose();
    }
  });

  it('maps a deeply nested record to unknown', async () => {
    const root: Record<string, unknown> = {};
    let cursor = root;
    for (let i = 0; i < 60_000; i += 1) {
      const next: Record<string, unknown> = {};
      cursor.next = next;
      cursor = next;
    }
    const sandbox = await sandboxFor(ECHO);
    try {
      expect(sandbox.classify(root)).toBe('unknown');
      expect(sandbox.classify({ label: 'ignore' })).toBe('ignore');
    } finally {
      sandbox.dispose();
    }
  });

  it('stops classifying past maxRecords', async () => {
    const sandbox = await sandboxFor(ECHO, { maxRecords: 2 });
    try {
      expect(sandbox.classify({ label: 'ignore' })).toBe('ignore');
      expect(sandbox.classify({ label: 'ignore' })).toBe('ignore');
      expect(sandbox.classify({ label: 'ignore' })).toBe('unknown');
      expect(sandbox.stats().calls).toBe(3);
    } finally {
      sandbox.dispose();
    }
  });
});

describe('classifier load deadline', () => {
  it('rejects a source whose top-level code never returns, bounded by loadMs', async () => {
    await expect(sandboxFor('while (true) {}\nfunction classify() { return "ignore"; }', { loadMs: 40 })).rejects.toThrow();
  });

  it('does not apply the per-record budget to loading', async () => {
    const sandbox = await sandboxFor(ECHO, { perRecordMs: 1, loadMs: 5000 });
    sandbox.dispose();
  });

  it('charges rebuilds to the total budget so a slow-loading hostile source stays bounded', async () => {
    const source =
      'var t = Date.now(); while (Date.now() - t < 80) {}\n' +
      'function classify() { while (true) {} }';
    const sandbox = await sandboxFor(source, { loadMs: 200, perRecordMs: 10, totalMs: 300 });
    const started = Date.now();
    for (let i = 0; i < 200; i += 1) sandbox.classify({ n: i });
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(300 + 200 + 1000);
    expect(sandbox.stats().calls).toBe(200);
    sandbox.dispose();
  });
});
