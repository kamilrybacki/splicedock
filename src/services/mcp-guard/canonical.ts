// RFC 8785 (JSON Canonicalization Scheme) over plain JSON values.
// Pure: no I/O. Numbers use ECMAScript Number::toString, which RFC 8785
// mandates; keys sort by UTF-16 code units, which is the default string order.

export class CanonicalizeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CanonicalizeError';
  }
}

const MAX_DEPTH = 64;

function assertWellFormed(s: string, what: string): void {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = s.charCodeAt(i + 1);
      if (!(n >= 0xdc00 && n <= 0xdfff)) throw new CanonicalizeError(`lone surrogate in ${what}`);
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      throw new CanonicalizeError(`lone surrogate in ${what}`);
    }
  }
}

function isPlainObject(v: object): boolean {
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function write(value: unknown, depth: number, seen: Set<object>): string {
  if (depth > MAX_DEPTH) throw new CanonicalizeError('maximum depth exceeded');
  switch (typeof value) {
    case 'string':
      assertWellFormed(value, 'string');
      return JSON.stringify(value);
    case 'number':
      if (!Number.isFinite(value)) throw new CanonicalizeError('non-finite number');
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'object': {
      if (value === null) return 'null';
      if (seen.has(value)) throw new CanonicalizeError('cycle');
      seen.add(value);
      try {
        if (Array.isArray(value)) {
          return `[${value.map(v => write(v, depth + 1, seen)).join(',')}]`;
        }
        if (!isPlainObject(value)) throw new CanonicalizeError('non-plain object');
        const rec = value as Record<string, unknown>;
        const parts = Object.keys(rec)
          .sort()
          .map(k => {
            assertWellFormed(k, 'key');
            return `${JSON.stringify(k)}:${write(rec[k], depth + 1, seen)}`;
          });
        return `{${parts.join(',')}}`;
      } finally {
        seen.delete(value);
      }
    }
    default:
      throw new CanonicalizeError(`unsupported value type: ${typeof value}`);
  }
}

export function canonicalize(value: unknown): string {
  return write(value, 0, new Set());
}
