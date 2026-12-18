import { afterEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { ADMIN_SESSION_COOKIE } from '../../../src/services/admin/adapters/fastify/auth.js';
import { registerWebUiRoutes } from '../../../src/services/admin/adapters/fastify/web.js';
import type { WebUiOptions } from '../../../src/services/admin/adapters/fastify/web/types.js';
import { collectLibs } from '../../../src/services/admin/adapters/fastify/web/sources/editor-routes.js';
import {
  contractDeclarations,
  fieldsAt,
  inferShape,
  listFields,
  shapeToType,
  shortType,
} from '../../../src/services/admin/adapters/fastify/web/sources/editor/infer-row.js';
import {
  buildVirtualSource,
  contractCheck,
} from '../../../src/services/admin/adapters/fastify/web/sources/editor/virtual-source.js';

const token = 'editor-admin-fixture';
const cookie = `${ADMIN_SESSION_COOKIE}=${token}`;
const libDir = dirname(createRequire(import.meta.url).resolve('typescript/lib/typescript.js'));

describe('inferShape / shapeToType', () => {
  const shape = inferShape([
    { domain: 'evil.example', score: 9, tags: ['c2'], meta: { asn: 1 }, 'first-seen': '2026', note: null },
    { domain: 'bad.example', score: '3', tags: [] },
  ]);

  it('merges rows, marks missing fields optional and unions primitive types', () => {
    const type = shapeToType(shape);
    expect(type).toContain('domain: string;');
    expect(type).toContain('score: string | number;');
    expect(type).toContain('tags: Array<string>;');
    expect(type).toContain('meta?: {');
    expect(type).toContain('"first-seen"?: string;');
    expect(type).toContain('note?: null;');
  });

  it('gives short types for the panel', () => {
    expect(shortType(inferShape([[1, 'a']]))).toBe('(string | number)[]');
    expect(shortType(inferShape([]))).toBe('unknown');
  });

  it('lists fields with access paths, quoting non-identifier keys', () => {
    const fields = listFields(shape);
    const access = fields.map(f => f.access);
    expect(access).toContain('row.domain');
    expect(access).toContain('row.meta.asn');
    expect(access).toContain('row["first-seen"]');
    const meta = fields.find(f => f.access === 'row.meta')!;
    expect(meta.optional).toBe(true);
    expect(fields.find(f => f.access === 'row.meta.asn')!.depth).toBe(1);
    expect(fields.find(f => f.access === 'row.note')!.optional).toBe(true);
  });

  it('returns the fields at a path, or [] for an unknown one', () => {
    expect(fieldsAt(shape, []).map(f => f.key)).toContain('domain');
    expect(fieldsAt(shape, ['meta']).map(f => f.key)).toEqual(['asn']);
    expect(fieldsAt(shape, ['nope'])).toEqual([]);
    expect(fieldsAt(shape, ['domain'])).toEqual([]);
  });

  it('ignores prototype keys', () => {
    const polluted = inferShape([JSON.parse('{"__proto__": {"x": 1}, "ok": 1}')]);
    expect(listFields(polluted).map(f => f.key)).toEqual(['ok']);
  });

  it('builds contract declarations with mapping attributes', () => {
    const decl = contractDeclarations(shape, ['severity', 'bad-key']);
    expect(decl).toContain('Row');
    expect(decl).toContain('readonly severity?: string;');
    expect(decl).toContain('readonly "bad-key"?: string;');
    expect(contractDeclarations(shape, [])).toContain('Readonly<Record<string, string>>');
  });
});

describe('buildVirtualSource', () => {
  it('blanks export and inserts the param and return types', () => {
    const src = 'export function process(row) {\n  return null;\n}';
    const v = buildVirtualSource(src, 'process');
    expect(v.text).toContain('       function process(row: Row): Indicator | readonly Indicator[] | null | undefined | void {');
    const realBody = src.indexOf('return');
    expect(v.text.slice(v.toVirtual(realBody), v.toVirtual(realBody) + 6)).toBe('return');
    expect(v.toReal(v.toVirtual(realBody))).toBe(realBody);
    const inserted = v.text.indexOf(': Row');
    expect(v.toReal(inserted + 2)).toBe(src.indexOf('row') + 3);
    expect(v.entry).toEqual({ from: src.indexOf('process'), to: src.indexOf('process') + 7 });
  });

  it('leaves an annotated signature alone', () => {
    const src = 'function classify(record: SourceRecord): Label { return "unknown"; }';
    const v = buildVirtualSource(src, 'classify');
    expect(v.text).toBe(src);
    expect(v.toVirtual(10)).toBe(10);
  });

  it('inserts only the return type when the param is annotated', () => {
    const v = buildVirtualSource('function classify(r: SourceRecord) { return "x"; }', 'classify');
    expect(v.text).toBe('function classify(r: SourceRecord): Label { return "x"; }');
  });

  it('reports no entry when the function is missing', () => {
    const v = buildVirtualSource('const x = 1;', 'process');
    expect(v.entry).toBeNull();
    expect(v.text).toBe('const x = 1;');
  });

  it('has a contract check per mode', () => {
    expect(contractCheck('process')).toContain('= process;');
    expect(contractCheck('classify')).toContain('=> Label = classify;');
  });
});

describe('collectLibs', () => {
  it('follows lib references from es2020 down to es5', async () => {
    const libs = await collectLibs(libDir);
    expect(Object.keys(libs)).toEqual(expect.arrayContaining(['lib.es2020.d.ts', 'lib.es5.d.ts']));
    expect(Object.keys(libs).every(name => /^lib\.[a-z0-9.]+\.d\.ts$/.test(name))).toBe(true);
    expect(Object.keys(libs)).not.toContain('lib.dom.d.ts');
  });
});

describe('editor asset routes', () => {
  let app: ReturnType<typeof Fastify> | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  function build() {
    app = Fastify();
    registerWebUiRoutes(app, { expectedToken: token } as unknown as WebUiOptions);
    return app;
  }

  it('requires a session for every asset', async () => {
    const a = build();
    for (const url of ['/admin/sources-editor.js', '/admin/sources-ts-worker.js', '/admin/sources-ts/typescript.js', '/admin/sources-ts/libs.json']) {
      expect((await a.inject({ method: 'GET', url })).statusCode).toBe(302);
    }
  });

  it('serves libs.json gzipped when accepted, with cache and vary headers', async () => {
    const a = build();
    const res = await a.inject({ method: 'GET', url: '/admin/sources-ts/libs.json', headers: { cookie, 'accept-encoding': 'gzip' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(res.headers.vary).toContain('accept-encoding');
    expect(res.headers['cache-control']).toBe('private, max-age=86400');
    const libs = JSON.parse(gunzipSync(res.rawPayload).toString('utf8')) as Record<string, string>;
    expect(libs['lib.es5.d.ts']).toContain('interface Array<T>');
  });

  it('serves the editor bundle uncompressed without a cache header when gzip is not accepted', async () => {
    const a = build();
    const res = await a.inject({ method: 'GET', url: '/admin/sources-editor.js', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.headers['cache-control']).toBeUndefined();
    expect(res.headers['content-type']).toContain('javascript');
    expect(res.body.length).toBeGreaterThan(1000);
  }, 30_000);
});
