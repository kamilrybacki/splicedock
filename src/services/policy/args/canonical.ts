/** Canonical JSON for args policy hashing: sorted keys, strict types, bounded size. */
export const ARGS_APPROVAL_CWD = 'args:v1';
export const MAX_CANONICAL_CHARS = 65_536;
const MAX_DEPTH = 32;
/** What `ArgsCanonicalError` stands for, in words for the agent. */
export const UNEVALUABLE = `the arguments are longer than ${MAX_CANONICAL_CHARS} characters as JSON, nested deeper than ${MAX_DEPTH} levels, or no JSON`;

export class ArgsCanonicalError extends Error {
  constructor(public readonly code: 'too_deep' | 'too_large' | 'unsupported') {
    super(`args_canonical_${code}`);
    this.name = 'ArgsCanonicalError';
  }
}

function render(value: unknown, depth: number): string {
  if (depth > MAX_DEPTH) throw new ArgsCanonicalError('too_deep');
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw new ArgsCanonicalError('unsupported');
      return JSON.stringify(value);
    case 'object':
      return Array.isArray(value) ? renderArray(value, depth) : renderObject(value, depth);
    default:
      throw new ArgsCanonicalError('unsupported');
  }
}

function renderArray(value: unknown[], depth: number): string {
  return `[${value.map(v => (v === undefined ? 'null' : render(v, depth + 1))).join(',')}]`;
}

function renderObject(value: object, depth: number): string {
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new ArgsCanonicalError('unsupported');
  const rec = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of Object.keys(rec).sort()) {
    if (rec[key] === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${render(rec[key], depth + 1)}`);
  }
  return `{${parts.join(',')}}`;
}

export function canonicalJson(value: unknown): string {
  const out = render(value, 0);
  if (out.length > MAX_CANONICAL_CHARS) throw new ArgsCanonicalError('too_large');
  return out;
}
