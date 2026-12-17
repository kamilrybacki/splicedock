// Feed body -> rows. Untrusted text only; no value is ever logged.
// Every parser enforces the same hard row cap.

import type { Parser } from './definition.js';
import { readPath } from './path.js';

export type Row = unknown;
export interface ParsedRows {
  readonly rows: readonly Row[];
  /** Lines a jsonl parser could not read (blank lines do not count). */
  readonly skipped: number;
}

const MAX_ROWS = 200_000;
const BLOCKED_HEADERS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

function capped(rows: Row[]): Row[] {
  if (rows.length > MAX_ROWS) throw new Error('parser: too many rows');
  return rows;
}

function parseJson(parser: Extract<Parser, { type: 'json' }>, body: string): ParsedRows {
  const document: unknown = JSON.parse(body);
  const rows = readPath(document, parser.path);
  if (!Array.isArray(rows)) throw new Error('parser: path is not an array');
  return { rows: capped(rows), skipped: 0 };
}

function parseJsonl(body: string): ParsedRows {
  const rows: Row[] = [];
  let skipped = 0;
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    try {
      rows.push(JSON.parse(trimmed));
    } catch {
      skipped += 1;
    }
  }
  return { rows: capped(rows), skipped };
}

function splitCsv(body: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  while (i < body.length) {
    const ch = body[i];
    if (inQuotes) {
      if (ch === '"') {
        if (body[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      i += 1;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
      i += 1;
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\r') {
      i += 1;
    } else {
      field += ch;
      i += 1;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function parseCsv(parser: Extract<Parser, { type: 'csv' }>, body: string): ParsedRows {
  const table = splitCsv(body, parser.delimiter);
  if (table.length === 0) return { rows: [], skipped: 0 };
  const header = table[0];
  const objects: Row[] = [];
  for (const cells of table.slice(1)) {
    if (!cells.some(cell => cell !== '')) continue;
    const obj: Record<string, string> = {};
    header.forEach((name, index) => {
      if (name === '' || BLOCKED_HEADERS.has(name)) return;
      obj[name] = cells[index] ?? '';
    });
    objects.push(obj);
  }
  return { rows: capped(objects), skipped: 0 };
}

function parseText(body: string): ParsedRows {
  const rows: Row[] = [];
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    rows.push(trimmed);
  }
  return { rows: capped(rows), skipped: 0 };
}

export function parseRows(parser: Parser, body: string): ParsedRows {
  switch (parser.type) {
    case 'json':
      return parseJson(parser, body);
    case 'jsonl':
      return parseJsonl(body);
    case 'csv':
      return parseCsv(parser, body);
    case 'text':
      return parseText(body);
  }
}
