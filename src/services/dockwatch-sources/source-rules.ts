// The rules a custom source's TypeScript processor or classifier must satisfy (ADR 0018).
// This module is pure (no esbuild, zod or QuickJS): the server's transpiler and the admin
// editor's browser bundle both import it, so the editor's live lint and the server refuse
// exactly the same sources. Messages are fixed text; the source is never quoted.

export const LABELS = ['ignore', 'informational', 'suspicious', 'malicious', 'unknown'] as const;
export type Label = (typeof LABELS)[number];

export const INDICATOR_KINDS = ['host', 'package'] as const;

export const MAX_SOURCE_CHARS = 20_000;

/** The server returns at most this many indicators from one row; the rest are dropped. */
export const MAX_INDICATORS_PER_ROW = 256;

export type ProcessorMode = 'process' | 'classify';

// `import`, dynamic `import(`, `require(` and any `from '...'` (which is how an ES import or
// re-export is written) are all refused before esbuild runs. The patterns are deliberately
// blunt: the word `import` in a comment or a property name is refused too.
export const FORBIDDEN: readonly RegExp[] = [/\bimport\b/, /\brequire\s*\(/, /\bfrom\s*['"]/];
export const CLASSIFY_DECL = /\bfunction\s+classify\s*\(/;
export const PROCESS_DECL = /\bfunction\s+process\s*\(/;

export function declarationFor(mode: ProcessorMode): RegExp {
  return mode === 'process' ? PROCESS_DECL : CLASSIFY_DECL;
}

export function hasForbiddenConstruct(source: string): boolean {
  return FORBIDDEN.some((pattern) => pattern.test(source));
}

export interface RuleViolation {
  readonly from: number;
  readonly to: number;
  readonly rule: 'too-large' | 'forbidden' | 'missing-function';
  readonly message: string;
}

const FORBIDDEN_MESSAGE = [
  'import is not allowed: the sandbox has no modules (the word is refused anywhere, comments included)',
  'require() is not allowed: the sandbox has no modules',
  "from '…' is not allowed: the sandbox has no modules",
];

/** Every rule the server applies before transpiling, with the offending range. */
export function checkSourceRules(source: string, mode: ProcessorMode): RuleViolation[] {
  const out: RuleViolation[] = [];
  if (source.length > MAX_SOURCE_CHARS) {
    out.push({
      from: MAX_SOURCE_CHARS, to: source.length, rule: 'too-large',
      message: `Source is longer than ${MAX_SOURCE_CHARS} characters`,
    });
  }
  FORBIDDEN.forEach((pattern, i) => {
    const global = new RegExp(pattern.source, 'g');
    for (const match of source.matchAll(global)) {
      const from = match.index ?? 0;
      out.push({ from, to: from + match[0].length, rule: 'forbidden', message: FORBIDDEN_MESSAGE[i] ?? 'not allowed' });
    }
  });
  if (!declarationFor(mode).test(source)) {
    out.push({
      from: 0, to: 0, rule: 'missing-function',
      message: `A top-level "function ${mode}(…)" declaration is required (arrow functions and methods are not picked up)`,
    });
  }
  return out;
}
