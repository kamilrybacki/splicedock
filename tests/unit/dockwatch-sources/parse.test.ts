import { describe, expect, it } from 'vitest';
import { parseRows } from '../../../src/services/dockwatch-sources/parse.js';
import type { SourceDefinition } from '../../../src/services/dockwatch-sources/definition.js';

type Parser = SourceDefinition['parser'];
const p = (parser: Parser) => parser;

describe('parseRows: json', () => {
  it('reads the whole array for the default path', () => {
    expect(parseRows(p({ type: 'json', path: '$' }), '[{"a":1},{"a":2}]').rows).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('applies a nested path', () => {
    const body = JSON.stringify({ data: { items: [{ domain: 'evil.example' }] } });
    expect(parseRows(p({ type: 'json', path: '$.data.items' }), body).rows).toEqual([{ domain: 'evil.example' }]);
  });

  it('throws when the path does not yield an array', () => {
    expect(() => parseRows(p({ type: 'json', path: '$.items' }), '{"items":{}}')).toThrow('parser: path is not an array');
  });

  it('reports skipped = 0', () => {
    expect(parseRows(p({ type: 'json', path: '$' }), '[]').skipped).toBe(0);
  });
});

describe('parseRows: jsonl', () => {
  it('parses one object per non-empty line and counts malformed lines', () => {
    const body = '{"a":1}\n\nnot json\n  {"a":2}  \n';
    const r = parseRows(p({ type: 'jsonl' }), body);
    expect(r.rows).toEqual([{ a: 1 }, { a: 2 }]);
    expect(r.skipped).toBe(1);
  });

  it('returns no rows for an empty body', () => {
    expect(parseRows(p({ type: 'jsonl' }), '\n \n')).toEqual({ rows: [], skipped: 0 });
  });
});

describe('parseRows: csv', () => {
  it('maps the header row onto objects and honours quotes and escaped quotes', () => {
    const body = 'domain,family\n"evil.example",bad\n"he said ""hi""",other\n';
    expect(parseRows(p({ type: 'csv', delimiter: ',' }), body).rows).toEqual([
      { domain: 'evil.example', family: 'bad' },
      { domain: 'he said "hi"', family: 'other' },
    ]);
  });

  it('supports a custom delimiter and CRLF', () => {
    const body = 'a;b\r\n1;2\r\n';
    expect(parseRows(p({ type: 'csv', delimiter: ';' }), body).rows).toEqual([{ a: '1', b: '2' }]);
  });

  it('keeps embedded newlines inside quotes', () => {
    const body = 'a,b\n"line1\nline2",x\n';
    expect(parseRows(p({ type: 'csv', delimiter: ',' }), body).rows).toEqual([{ a: 'line1\nline2', b: 'x' }]);
  });

  it('returns no rows for an empty body', () => {
    expect(parseRows(p({ type: 'csv', delimiter: ',' }), '').rows).toEqual([]);
  });
});

describe('parseRows: text', () => {
  it('trims, drops blank lines and skips # comments', () => {
    const body = '# a comment\n  evil.example  \n\nother.example\n   # indented comment\n';
    expect(parseRows(p({ type: 'text' }), body).rows).toEqual(['evil.example', 'other.example']);
  });
});

describe('parseRows: row cap', () => {
  it('throws once more than 200 000 rows would be produced', () => {
    const body = Array.from({ length: 200_001 }, (_, i) => String(i)).join('\n');
    expect(() => parseRows(p({ type: 'text' }), body)).toThrow('parser: too many rows');
  });

  it('accepts exactly 200 000 rows', () => {
    const body = Array.from({ length: 200_000 }, (_, i) => String(i)).join('\n');
    expect(parseRows(p({ type: 'text' }), body).rows.length).toBe(200_000);
  });
});
