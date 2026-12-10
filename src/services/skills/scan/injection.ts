// Prompt-injection phrases survive line-based matching when they are split
// across lines, padded with whitespace or written in fullwidth characters.
// This pass normalises (NFKC), strips zero-width characters and collapses
// whitespace. It streams through a bounded rolling window so memory stays
// proportional to the window, not to the file, however much NFKC expands it.

import type { ScanRule } from './index.js';
import { splitLines } from './text.js';

const ZERO_WIDTH = /[\u200B-\u200F\u2060\uFEFF]/;
const WINDOW = 65536;
const KEEP = 1024;
const CHUNK = 16384;

/** Split a line into pieces of at most CHUNK code units, never inside a surrogate pair. */
function* chunksOf(line: string): Generator<string> {
  let start = 0;
  while (start < line.length) {
    let end = Math.min(start + CHUNK, line.length);
    const last = line.charCodeAt(end - 1);
    if (end < line.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    yield line.slice(start, end);
    start = end;
  }
}

/** Lines (1-based) where the rule matches the collapsed whole-file text. */
export function collapsedMatches(content: string, rule: ScanRule): number[] {
  const flags = rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`;
  const pattern = new RegExp(rule.pattern.source, flags);
  const found = new Set<number>();
  let text = '';
  let lineOf: number[] = [];

  const flush = (final: boolean): void => {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      if (match.index !== undefined) found.add(lineOf[match.index] ?? 1);
      if (match[0].length === 0) break;
    }
    if (!final) {
      text = text.slice(-KEEP);
      lineOf = lineOf.slice(-KEEP);
    }
  };

  const lines = splitLines(content);
  for (let i = 0; i < lines.length; i++) {
    let pendingSpace = true;
    for (const piece of chunksOf(lines[i])) {
      for (const char of piece.normalize('NFKC')) {
        if (ZERO_WIDTH.test(char)) continue;
        if (/\s/.test(char)) {
          pendingSpace = true;
          continue;
        }
        if (pendingSpace && text.length > 0) {
          text += ' ';
          lineOf.push(i + 1);
        }
        pendingSpace = false;
        text += char;
        for (let k = 0; k < char.length; k++) lineOf.push(i + 1);
        if (text.length >= WINDOW) flush(false);
      }
    }
  }
  flush(true);
  return [...found];
}
