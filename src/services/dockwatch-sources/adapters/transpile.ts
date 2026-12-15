// Type-strip a custom source classifier with esbuild (ADR 0018, "Processors: sandboxed
// TypeScript"). `typescript` is a dev dependency and is not shipped in the image, so this
// only strips syntax: type errors are NOT detected here, only syntax errors and forbidden
// constructs. Every error string is fixed text — the source is untrusted and never echoed.

import { transformSync } from 'esbuild';
import {
  createClassifierSandbox,
  createProcessorSandbox,
  type ClassifierSandbox,
  type ProcessorSandbox,
  type SandboxLimits,
} from './sandbox.js';

export type TranspileResult = { readonly ok: true; readonly js: string } | { readonly ok: false; readonly error: string };

export type CompileResult = { readonly ok: true; readonly sandbox: ClassifierSandbox } | { readonly ok: false; readonly error: string };

export type CompileProcessorResult = { readonly ok: true; readonly sandbox: ProcessorSandbox } | { readonly ok: false; readonly error: string };

const MAX_SOURCE_CHARS = 20_000;

// `import`, dynamic `import(`, `require(` and any `from '...'` (which is how an ES import or
// re-export is written) are all refused before esbuild runs.
const FORBIDDEN = [/\bimport\b/, /\brequire\s*\(/, /\bfrom\s*['"]/];
const CLASSIFY_DECL = /\bfunction\s+classify\s*\(/;
const PROCESS_DECL = /\bfunction\s+process\s*\(/;

function hasForbiddenConstruct(source: string): boolean {
  return FORBIDDEN.some((pattern) => pattern.test(source));
}

/** Removes the `export { classify };` trailer esbuild emits for ESM output. */
function stripExports(js: string): string {
  return js.replace(/export\s*\{[^}]*\}\s*;?/g, '').replace(/\bexport\s+(?=(?:async\s+)?function\b)/g, '').trim();
}

export function transpileClassifier(source: string): TranspileResult {
  if (source.length > MAX_SOURCE_CHARS) return { ok: false, error: 'too large' };
  if (hasForbiddenConstruct(source)) return { ok: false, error: 'imports are not allowed' };
  if (!CLASSIFY_DECL.test(source)) return { ok: false, error: 'classify function missing' };

  let js: string;
  try {
    js = transformSync(source, { loader: 'ts', target: 'es2020', format: 'esm' }).code;
  } catch {
    // esbuild quotes neither the source nor the record; discard its message regardless.
    return { ok: false, error: 'syntax error' };
  }
  const stripped = stripExports(js);
  if (!CLASSIFY_DECL.test(stripped)) return { ok: false, error: 'classify function missing' };
  return { ok: true, js: stripped };
}

/** Transpile and build the sandbox in one step, mapping any load failure to a fixed error. */
export async function compileClassifier(tsSource: string, limits?: SandboxLimits): Promise<CompileResult> {
  const transpiled = transpileClassifier(tsSource);
  if (!transpiled.ok) return { ok: false, error: transpiled.error };
  try {
    const sandbox = await createClassifierSandbox(transpiled.js, limits);
    return { ok: true, sandbox };
  } catch {
    return { ok: false, error: 'classifier failed to load' };
  }
}

export function transpileProcessor(source: string): TranspileResult {
  if (source.length > MAX_SOURCE_CHARS) return { ok: false, error: 'too large' };
  if (hasForbiddenConstruct(source)) return { ok: false, error: 'imports are not allowed' };
  if (!PROCESS_DECL.test(source)) return { ok: false, error: 'process function missing' };

  let js: string;
  try {
    js = transformSync(source, { loader: 'ts', target: 'es2020', format: 'esm' }).code;
  } catch {
    return { ok: false, error: 'syntax error' };
  }
  const stripped = stripExports(js);
  if (!PROCESS_DECL.test(stripped)) return { ok: false, error: 'process function missing' };
  return { ok: true, js: stripped };
}

export async function compileProcessor(tsSource: string, limits?: SandboxLimits): Promise<CompileProcessorResult> {
  const transpiled = transpileProcessor(tsSource);
  if (!transpiled.ok) return { ok: false, error: transpiled.error };
  try {
    const sandbox = await createProcessorSandbox(transpiled.js, limits);
    return { ok: true, sandbox };
  } catch {
    return { ok: false, error: 'processor failed to load' };
  }
}
