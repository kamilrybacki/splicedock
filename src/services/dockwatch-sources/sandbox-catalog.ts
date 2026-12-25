// What a Dockwatch processor or classifier can use inside the QuickJS sandbox (ADR 0018).
// One list feeds the editor's lint, the help panel in step 3 of the source wizard and the
// anti-drift test that compares it with a fresh sandbox's globals. Pure data and string
// scanning: it is bundled into the browser editor too, so it imports nothing.

/** Default limits of one sandbox (adapters/sandbox.ts reads them from here). */
export const SANDBOX_LIMITS = {
  memoryBytes: 16 * 1024 * 1024,
  // Low enough that QuickJS notices a runaway recursion itself and fails only that row. Above
  // about 400 KiB the stack of the host process runs out first, which breaks the whole module.
  stackBytes: 320 * 1024,
  perRecordMs: 50,
  totalMs: 5_000,
  loadMs: 1_000,
  maxRecords: 200_000,
  /** One row or record, as JSON. */
  maxRecordBytes: 16 * 1024,
  /** What process(row) returns, as JSON. */
  maxResultBytes: 64 * 1024,
} as const;

/** ECMAScript globals QuickJS provides. Checked against a live context by a test. */
export const SANDBOX_BUILTINS: readonly string[] = [
  'AggregateError', 'Array', 'ArrayBuffer', 'BigInt', 'BigInt64Array', 'BigUint64Array',
  'Boolean', 'DataView', 'Date', 'Error', 'EvalError', 'FinalizationRegistry', 'Float16Array',
  'Float32Array', 'Float64Array', 'Function', 'Infinity', 'Int16Array', 'Int32Array',
  'Int8Array', 'InternalError', 'Iterator', 'JSON', 'Map', 'Math', 'NaN', 'Number', 'Object',
  'Promise', 'Proxy', 'RangeError', 'ReferenceError', 'Reflect', 'RegExp', 'Set',
  'SharedArrayBuffer', 'String', 'Symbol', 'SyntaxError', 'TypeError', 'URIError',
  'Uint16Array', 'Uint32Array', 'Uint8Array', 'Uint8ClampedArray', 'WeakMap', 'WeakRef',
  'WeakSet', 'decodeURI', 'decodeURIComponent', 'encodeURI', 'encodeURIComponent', 'escape',
  'eval', 'globalThis', 'isFinite', 'isNaN', 'parseFloat', 'parseInt', 'undefined', 'unescape',
];

/** Globals the sandbox adds itself (sandbox-prelude.ts). `console` does nothing. */
export const SANDBOX_ADDITIONS: readonly string[] = [
  'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'atob', 'btoa', 'console', 'dw',
];

export interface SandboxHelper {
  readonly signature: string;
  readonly description: string;
}

/** The `dw` helpers (sandbox-prelude-dw.ts), for the editor panel. None of them throws. */
export const SANDBOX_HELPERS: readonly SandboxHelper[] = [
  { signature: 'dw.host(x)', description: 'host of a URL, email or bare host, defanged or not; null for IPv6, non-ASCII or junk' },
  { signature: 'dw.pkg(ecosystem, name, version?)', description: "'ecosystem:name@version' (ecosystem lowercased), or null" },
  { signature: 'dw.refang(s)', description: 'undoes hxxp(s), [.], (.), {.}, [dot], [:], [://], [@], [at]' },
  { signature: 'dw.isIP(x)', description: '4, 6 or 0, as node:net isIP' },
  { signature: 'dw.str(x)', description: 'trimmed non-empty string or finite number as a string, else null' },
  { signature: 'dw.list(x)', description: 'an array as is; null/undefined as []; anything else as [x]' },
];

/** Browser/Node globals people reach for that do not exist in the sandbox. */
export const SANDBOX_MISSING: readonly string[] = [
  'fetch', 'XMLHttpRequest', 'WebSocket', 'setTimeout', 'setInterval',
  'clearTimeout', 'clearInterval', 'setImmediate', 'queueMicrotask', 'structuredClone',
  'crypto', 'performance', 'Buffer',
  'process', 'window', 'document', 'self', 'navigator', 'localStorage', 'Intl', 'Blob',
  'AbortController',
];

/** Calls that run but give a different answer each time, so the same feed can classify differently. */
export const SANDBOX_NONDETERMINISTIC: readonly string[] = ['Math.random()', 'Date.now()', 'new Date()'];

export type SandboxHintRule = 'missing-global' | 'nondeterministic' | 'async';

export interface SandboxHint {
  readonly from: number;
  readonly to: number;
  readonly rule: SandboxHintRule;
  readonly severity: 'warning' | 'info';
  /** Fixed text; never contains the source. */
  readonly message: string;
}

const MISSING = new Set(SANDBOX_MISSING);

const MESSAGES: Record<SandboxHintRule, string> = {
  'missing-global':
    'Not available in the sandbox: this global does not exist there and throws ReferenceError. See "What runs in the sandbox".',
  nondeterministic:
    'Not deterministic: the result changes between runs, so the same feed can map differently. Use values from the row instead.',
  async:
    'async/await is not supported: the sandbox never runs the job queue, so a Promise result is dropped. Return the value directly.',
};

function hint(from: number, to: number, rule: SandboxHintRule): SandboxHint {
  return { from, to, rule, severity: rule === 'nondeterministic' ? 'info' : 'warning', message: MESSAGES[rule] };
}

/** Blanks comments and string/template literals (keeping offsets), so the scan only sees code. */
function codeOnly(source: string): string {
  const out = source.split('');
  let i = 0;
  const blank = (from: number, to: number): void => {
    for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      const stop = end < 0 ? source.length : end;
      blank(i, stop);
      i = stop;
    } else if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end < 0 ? source.length : end + 2;
      blank(i, stop);
      i = stop;
    } else if (ch === '"' || ch === "'" || ch === '`') {
      let k = i + 1;
      while (k < source.length && source[k] !== ch) k += source[k] === '\\' ? 2 : 1;
      blank(i, Math.min(k + 1, source.length));
      i = k + 1;
    } else {
      i++;
    }
  }
  return out.join('');
}

const IDENT = /[A-Za-z_$][\w$]*/g;
const DECLARED = /\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g;
const PARAMS = /\(([^()]*)\)\s*(?::[^={]*)?(?:=>|\{)/g;

/** Names the source declares itself (variables, functions, classes, parameters). */
function declaredNames(code: string): Set<string> {
  const names = new Set<string>();
  for (const m of code.matchAll(DECLARED)) names.add(m[1] as string);
  for (const m of code.matchAll(PARAMS)) {
    for (const p of (m[1] as string).matchAll(IDENT)) names.add(p[0]);
  }
  return names;
}

/**
 * Hints about sandbox features a source relies on but will not get. Advisory: the gateway
 * does not reject a source for these (checkSourceRules does that for forbidden constructs).
 */
export function sandboxHints(source: string): SandboxHint[] {
  const code = codeOnly(source);
  const declared = declaredNames(code);
  const hints: SandboxHint[] = [];
  for (const m of code.matchAll(IDENT)) {
    const name = m[0];
    const from = m.index as number;
    const before = code.slice(0, from).trimEnd();
    if (before.endsWith('.') && !before.endsWith('...')) continue; // a property, e.g. row.console
    const to = from + name.length;
    const after = code.slice(to).trimStart();
    if (/^:(?!:)/.test(after) && /[{,]$/.test(before)) continue; // an object key, e.g. { fetch: 1 }
    if (MISSING.has(name) && !declared.has(name)) hints.push(hint(from, to, 'missing-global'));
    else if (name === 'async' || name === 'await') {
      if (/^(?:function\b|\(|[A-Za-z_$])/.test(after) && !declared.has(name)) hints.push(hint(from, to, 'async'));
    } else if (name === 'Math') {
      const random = /^\s*\.\s*random\b/.exec(code.slice(to));
      if (random) hints.push(hint(from, to + random[0].length, 'nondeterministic'));
    } else if (name === 'Date' && !declared.has('Date')) {
      const now = /^\s*\.\s*now\b/.exec(code.slice(to));
      const isNew = /\bnew\s*$/.test(before) && !/^\(\s*[^)\s]/.test(after);
      const isCall = !isNew && !/\bnew\s*$/.test(before) && /^\(/.test(after);
      if (now) hints.push(hint(from, to + now[0].length, 'nondeterministic'));
      else if (isNew || isCall) hints.push(hint(isNew ? before.lastIndexOf('new') : from, to, 'nondeterministic'));
    }
  }
  return hints;
}
