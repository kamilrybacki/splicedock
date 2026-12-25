import { describe, expect, it, vi } from 'vitest';
import { compileClassifier, compileProcessor } from '../../../src/services/dockwatch-sources/adapters/transpile.js';
import { explainProcessedOutput } from '../../../src/services/dockwatch-sources/adapters/sandbox.js';
import { DRY_RUN_MAX_ROWS, runDryRun } from '../../../src/services/dockwatch-sources/dry-run.js';

const deps = { compile: compileClassifier, compileProcessor };
const jsonl = (rows: unknown[]) => rows.map(r => JSON.stringify(r)).join('\n');

describe('explainProcessedOutput', () => {
  it('keeps valid indicators, coerces bad labels and names every drop', () => {
    const out = explainProcessedOutput(JSON.stringify([
      { kind: 'host', value: 'a.example', label: 'malicious' },
      { kind: 'host', value: 'b.example', label: 'nope' },
      { kind: 'ip', value: '1.2.3.4' },
      { kind: 'package', value: 7 },
      'str',
    ]));
    expect(out.indicators).toEqual([
      { kind: 'host', value: 'a.example', label: 'malicious' },
      { kind: 'host', value: 'b.example', label: 'unknown' },
    ]);
    expect(out.coerced).toBe(1);
    expect(out.drops).toEqual(['bad_kind', 'value_not_string', 'not_object']);
  });

  it('treats null as nothing and a scalar or bad JSON as a drop', () => {
    expect(explainProcessedOutput('null')).toEqual({ indicators: [], drops: [], coerced: 0 });
    expect(explainProcessedOutput('5').drops).toEqual(['not_object']);
    expect(explainProcessedOutput('{').drops).toEqual(['not_json']);
  });
});

describe('runDryRun', () => {
  it('runs process(row) per row and reports normalisation drops', async () => {
    const source = `export function process(row: { d: string; s: number }) {
      if (row.s < 0) throw new Error('x');
      return [{ kind: 'host', value: row.d, label: row.s > 5 ? 'malicious' : 'oops' }];
    }`;
    const sample = jsonl([{ d: 'Evil.Example', s: 9 }, { d: 'not a host!', s: 1 }, { d: 'x.example', s: -1 }, { d: 'y.example', s: 1 }]);
    const res = await runDryRun({ mode: 'process', source, parser: { type: 'jsonl' }, sample }, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.rows[0]).toEqual({ index: 0, outcome: 'ok', emitted: [{ kind: 'host', value: 'evil.example', label: 'malicious' }], drops: [], coerced: 0 });
    expect(res.rows[1]).toMatchObject({ outcome: 'ok', emitted: [], drops: ['host_invalid'], coerced: 1 });
    expect(res.rows[2]).toMatchObject({ outcome: 'threw', emitted: [] });
    expect(res.rows[3]).toMatchObject({ emitted: [{ value: 'y.example', label: 'unknown' }], coerced: 1 });
    expect(res.totals).toEqual({ rows: 4, emitted: 2, dropped: 1, failed: 1 });
    expect(res.truncated).toBe(false);
  });

  it('runs classify(record) after the mapping', async () => {
    const res = await runDryRun({
      mode: 'classify',
      source: 'function classify(r) { return r.attributes.sev === "high" ? "malicious" : "informational"; }',
      parser: { type: 'jsonl' },
      sample: jsonl([{ h: 'a.example', sev: 'high' }, { h: 'b.example', sev: 'low' }, { nope: 1 }]),
      mapping: { kind: 'host', value: '$.h', attributes: { sev: '$.sev' } },
    }, deps);
    expect(res).toMatchObject({
      ok: true,
      rows: [
        { emitted: [{ value: 'a.example', label: 'malicious' }] },
        { emitted: [{ value: 'b.example', label: 'informational' }] },
        { emitted: [], drops: ['mapping_empty'] },
      ],
    });
  });

  it('applies the default label in map mode without compiling anything', async () => {
    const compile = vi.fn();
    const res = await runDryRun({
      mode: 'map', source: '', parser: { type: 'text' }, sample: 'a.example\nb.example',
      mapping: { kind: 'host', value: '$' }, defaultLabel: 'malicious',
    }, { compile });
    expect(compile).not.toHaveBeenCalled();
    expect(res).toMatchObject({ ok: true, totals: { rows: 2, emitted: 2 } });
    if (res.ok) expect(res.rows.every(r => r.emitted[0]?.label === 'malicious')).toBe(true);
  });

  it('caps the rows and says so', async () => {
    const sample = Array.from({ length: DRY_RUN_MAX_ROWS + 5 }, (_, i) => `h${i}.example`).join('\n');
    const res = await runDryRun({ mode: 'map', source: '', parser: { type: 'text' }, sample, mapping: { kind: 'host', value: '$' } }, deps);
    expect(res).toMatchObject({ ok: true, truncated: true, totals: { rows: DRY_RUN_MAX_ROWS } });
  });

  it('says when the script broke its sandbox', async () => {
    const source = 'function process(r) { JSON.parse("[".repeat(100000) + "]".repeat(100000)); return []; }';
    expect(await runDryRun({ mode: 'process', source, parser: { type: 'text' }, sample: 'a' }, deps))
      .toEqual({ ok: false, error: 'the script broke its sandbox, usually by recursing too deeply' });
  });

  it('answers with fixed text and never echoes the source or sample', async () => {
    const marker = 'SECRET_MARKER_123';
    const bad = [
      await runDryRun({ mode: 'process', source: `function nope() { ${marker} }`, parser: { type: 'text' }, sample: 'a' }, deps),
      await runDryRun({ mode: 'classify', source: 'function classify(r) { return "x"; }', parser: { type: 'text' }, sample: 'a' }, deps),
      await runDryRun({ mode: 'process', source: 'function process(r) {}', parser: { type: 'json', path: '$' }, sample: `{${marker}` }, deps),
      await runDryRun({ mode: 'process', source: 'function process(r) {}', parser: { type: 'text' }, sample: 'a' }, { compile: compileClassifier }),
      await runDryRun({ mode: 'weird', marker }, deps),
    ];
    for (const r of bad) {
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).not.toContain(marker);
    }
    expect(bad.slice(1).map(r => (r.ok ? '' : r.error))).toEqual([
      'invalid dry-run request', 'sample could not be parsed', 'processor dry run unavailable', 'invalid dry-run request',
    ]);
  });
});
