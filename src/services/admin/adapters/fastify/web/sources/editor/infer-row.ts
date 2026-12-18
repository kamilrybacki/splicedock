// Infers the shape of a custom source's rows from the wizard's pasted sample, for the
// Dockwatch → Sources code editor: the contract panel lists the fields, completion after
// `row.` offers them, and the opt-in TypeScript check types `row` with the generated `Row`.
// Pure and DOM-free so it is unit tested and bundled into the browser as is. The sample is
// untrusted: keys are quoted when they are not identifiers, examples are clipped, and the
// walk is bounded in depth, rows and keys.

import { SANDBOX_DECLARATIONS } from '../../../../../../dockwatch-sources/sandbox-declarations.js';

export type Primitive = 'string' | 'number' | 'boolean' | 'null';

export interface ObjectShape {
  /** Rows (or array elements) this object variant was seen in. */
  seen: number;
  fields: Map<string, { shape: Shape; seen: number }>;
}

export interface Shape {
  prims: Set<Primitive>;
  obj?: ObjectShape;
  /** Element shape; `null` when every array seen was empty. */
  arr?: Shape | null;
  example?: string;
}

export interface FieldInfo {
  /** Access expression from the root, e.g. `row.meta.tags` or `row["first seen"]`. */
  readonly access: string;
  readonly key: string;
  readonly depth: number;
  readonly type: string;
  readonly optional: boolean;
  readonly example?: string;
}

const MAX_ROWS = 50;
const MAX_DEPTH = 5;
const MAX_KEYS = 64;
const MAX_EXAMPLE = 40;
const IDENT = /^[A-Za-z_$][\w$]*$/;
const BLOCKED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

function emptyShape(): Shape {
  return { prims: new Set() };
}

function clipExample(value: string): string {
  const flat = value.replace(/\s+/g, ' ');
  return flat.length > MAX_EXAMPLE ? `${flat.slice(0, MAX_EXAMPLE)}…` : flat;
}

function addValue(shape: Shape, value: unknown, depth: number): void {
  if (value === null || value === undefined) {
    shape.prims.add('null');
    return;
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    shape.prims.add(typeof value as Primitive);
    shape.example ??= clipExample(JSON.stringify(value));
    return;
  }
  if (depth >= MAX_DEPTH) return;
  if (Array.isArray(value)) {
    if (shape.arr === undefined) shape.arr = null;
    for (const item of value.slice(0, MAX_ROWS)) {
      shape.arr ??= emptyShape();
      addValue(shape.arr, item, depth + 1);
    }
    return;
  }
  if (typeof value === 'object') {
    const obj = (shape.obj ??= { seen: 0, fields: new Map() });
    obj.seen += 1;
    for (const key of Object.keys(value).slice(0, MAX_KEYS)) {
      if (BLOCKED_KEYS.has(key)) continue;
      let field = obj.fields.get(key);
      if (!field) {
        if (obj.fields.size >= MAX_KEYS) continue;
        field = { shape: emptyShape(), seen: 0 };
        obj.fields.set(key, field);
      }
      field.seen += 1;
      addValue(field.shape, (value as Record<string, unknown>)[key], depth + 1);
    }
  }
}

/** The merged shape of every sample row (at most the first 50). */
export function inferShape(rows: readonly unknown[]): Shape {
  const root = emptyShape();
  for (const row of rows.slice(0, MAX_ROWS)) addValue(root, row, 0);
  return root;
}

export function propertyKey(key: string): string {
  return IDENT.test(key) ? key : JSON.stringify(key);
}

function accessFor(parent: string, key: string): string {
  return IDENT.test(key) ? `${parent}.${key}` : `${parent}[${JSON.stringify(key)}]`;
}

function isEmpty(shape: Shape): boolean {
  return shape.prims.size === 0 && shape.obj === undefined && shape.arr === undefined;
}

/** The TypeScript type for a shape; `indent` is the current nesting for object literals. */
export function shapeToType(shape: Shape, indent = ''): string {
  if (isEmpty(shape)) return 'unknown';
  const parts: string[] = [];
  for (const prim of ['string', 'number', 'boolean'] as const) if (shape.prims.has(prim)) parts.push(prim);
  if (shape.obj) {
    const inner = `${indent}  `;
    const lines = [...shape.obj.fields.entries()].map(([key, field]) => {
      const optional = field.seen < shape.obj!.seen ? '?' : '';
      return `${inner}${propertyKey(key)}${optional}: ${shapeToType(field.shape, inner)};`;
    });
    parts.push(lines.length === 0 ? 'Record<string, unknown>' : `{\n${lines.join('\n')}\n${indent}}`);
  }
  if (shape.arr !== undefined) {
    const element = shape.arr === null ? 'unknown' : shapeToType(shape.arr, indent);
    parts.push(`Array<${element}>`);
  }
  if (shape.prims.has('null')) parts.push('null');
  return parts.join(' | ');
}

/** One-line type for the contract panel (objects and arrays are abbreviated). */
export function shortType(shape: Shape): string {
  if (isEmpty(shape)) return 'unknown';
  const parts: string[] = [];
  for (const prim of ['string', 'number', 'boolean'] as const) if (shape.prims.has(prim)) parts.push(prim);
  if (shape.obj) parts.push('object');
  if (shape.arr !== undefined) parts.push(shape.arr === null ? 'unknown[]' : `${shortType(shape.arr).includes('|') ? `(${shortType(shape.arr)})` : shortType(shape.arr)}[]`);
  if (shape.prims.has('null')) parts.push('null');
  return parts.join(' | ');
}

/** Flattened field list, parents before children, for the panel and completion. */
export function listFields(shape: Shape, root = 'row'): FieldInfo[] {
  const out: FieldInfo[] = [];
  const walk = (node: Shape, parent: string, depth: number): void => {
    if (!node.obj) return;
    for (const [key, field] of node.obj.fields) {
      const access = accessFor(parent, key);
      out.push({
        access, key, depth,
        type: shortType(field.shape),
        optional: field.seen < node.obj.seen || field.shape.prims.has('null'),
        ...(field.shape.example === undefined ? {} : { example: field.shape.example }),
      });
      walk(field.shape, access, depth + 1);
    }
  };
  walk(shape, root, 0);
  return out;
}

/** The fields reachable after `root.a.b.` (path = ['a', 'b']), or [] when unknown. */
export function fieldsAt(shape: Shape, path: readonly string[]): Array<{ key: string; type: string; optional: boolean; example?: string }> {
  let node: Shape | undefined = shape;
  for (const key of path) {
    node = node?.obj?.fields.get(key)?.shape;
    if (!node) return [];
  }
  if (!node.obj) return [];
  const obj = node.obj;
  return [...obj.fields.entries()].map(([key, field]) => ({
    key,
    type: shortType(field.shape),
    optional: field.seen < obj.seen,
    ...(field.shape.example === undefined ? {} : { example: field.shape.example }),
  }));
}

export const LABEL_TYPE = "'ignore' | 'informational' | 'suspicious' | 'malicious' | 'unknown'";

/**
 * Ambient declarations for the opt-in TypeScript check: `Row` from the sample, the
 * `SourceRecord` a classifier receives (attribute keys from the mapping), and the
 * `Indicator` a processor returns, plus the globals the sandbox adds (URL, URLSearchParams).
 */
export function contractDeclarations(rowShape: Shape, attributeKeys: readonly string[]): string {
  const attributes = attributeKeys.length === 0
    ? 'Readonly<Record<string, string>>'
    : `{\n${attributeKeys.map(k => `    readonly ${propertyKey(k)}?: string;`).join('\n')}\n  }`;
  return [
    '// Generated from the pasted sample and the mapping. Not part of your source.',
    `type Label = ${LABEL_TYPE};`,
    "type IndicatorKind = 'host' | 'package';",
    '/** One sample row, as the parser hands it to process(row). */',
    `type Row = ${shapeToType(rowShape)};`,
    '/** One indicator returned by process(row); a missing or invalid label becomes "unknown". */',
    'interface Indicator {',
    '  kind: IndicatorKind;',
    '  value: string;',
    '  label?: Label;',
    '}',
    '/** The record classify(record) receives after the mapping. */',
    'interface SourceRecord {',
    '  readonly kind: IndicatorKind;',
    '  readonly value: string;',
    '  readonly externalId?: string;',
    `  readonly attributes: ${attributes};`,
    '}',
    SANDBOX_DECLARATIONS,
  ].join('\n');
}
