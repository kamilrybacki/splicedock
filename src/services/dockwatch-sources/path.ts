// A deliberate mini path reader: "$", "$.a.b", "$.a[0].b". No eval, no wildcards.
// Prototype-pollution segments are treated as absent, and only own properties are read.

const BLOCKED_SEGMENTS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

type Token = string | number;

function tokenize(rest: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  while (i < rest.length) {
    const ch = rest[i];
    if (ch === '.') {
      i += 1;
      const start = i;
      while (i < rest.length && rest[i] !== '.' && rest[i] !== '[') i += 1;
      const key = rest.slice(start, i);
      if (key === '') return null;
      tokens.push(key);
    } else if (ch === '[') {
      i += 1;
      const start = i;
      while (i < rest.length && rest[i] !== ']') i += 1;
      if (i >= rest.length) return null;
      const index = rest.slice(start, i);
      i += 1;
      if (!/^\d+$/.test(index)) return null;
      tokens.push(Number(index));
    } else {
      return null;
    }
  }
  return tokens;
}

/** Reads `path` from `row`; anything malformed, blocked or missing yields undefined. */
export function readPath(row: unknown, path: string): unknown {
  if (path === '$') return row;
  if (!path.startsWith('$')) return undefined;
  const tokens = tokenize(path.slice(1));
  if (tokens === null) return undefined;

  let current: unknown = row;
  for (const token of tokens) {
    if (typeof token === 'number') {
      if (!Array.isArray(current)) return undefined;
      current = current[token];
    } else {
      if (BLOCKED_SEGMENTS.has(token)) return undefined;
      if (current === null || typeof current !== 'object') return undefined;
      if (!Object.prototype.hasOwnProperty.call(current, token)) return undefined;
      current = (current as Record<string, unknown>)[token];
    }
    if (current === undefined) return undefined;
  }
  return current;
}
