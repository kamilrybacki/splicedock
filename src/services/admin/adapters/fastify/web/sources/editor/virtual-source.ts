// The editor's source as the opt-in TypeScript check sees it. Pure, so it is unit tested
// and shared by the page bundle and the worker.
//
// - `export ` is blanked to spaces (same length, offsets unchanged): the server strips it
//   too, and a file without exports is a script, so it sees the ambient contract types.
// - An unannotated single parameter of the entry function gets `: Row` (process) or
//   `: SourceRecord` (classify) inserted, so `row.` is typed from the sample. Positions
//   after the insertion are shifted; toVirtual / toReal map between the two texts.
// - A separate check file assigns the function to the contract's signature, so a wrong
//   return type is reported too.

export type EditorMode = 'process' | 'classify';

export interface VirtualSource {
  readonly text: string;
  toVirtual(pos: number): number;
  toReal(pos: number): number;
  /** Real range of the entry function's name, where contract errors are shown. */
  readonly entry: { readonly from: number; readonly to: number } | null;
}

const EXPORT = /\bexport(\s+)/g;

export function paramTypeFor(mode: EditorMode): string {
  return mode === 'process' ? 'Row' : 'SourceRecord';
}

/** The contract's return type, inserted when the entry function has no annotation. */
export function returnTypeFor(mode: EditorMode): string {
  return mode === 'process' ? 'Indicator | readonly Indicator[] | null | undefined | void' : 'Label';
}

interface Insertion { readonly at: number; readonly text: string }

function withInsertions(text: string, insertions: readonly Insertion[]): Pick<VirtualSource, 'text' | 'toVirtual' | 'toReal'> {
  const sorted = [...insertions].sort((a, b) => a.at - b.at);
  let out = '';
  let last = 0;
  for (const { at, text: insert } of sorted) {
    out += text.slice(last, at) + insert;
    last = at;
  }
  out += text.slice(last);
  return {
    text: out,
    toVirtual: (p) => {
      let shift = 0;
      for (const { at, text: insert } of sorted) if (p >= at) shift += insert.length;
      return p + shift;
    },
    toReal: (v) => {
      let shift = 0;
      for (const { at, text: insert } of sorted) {
        const vAt = at + shift;
        if (v < vAt) break;
        if (v < vAt + insert.length) return at;
        shift += insert.length;
      }
      return v - shift;
    },
  };
}

export function buildVirtualSource(source: string, mode: EditorMode): VirtualSource {
  const blanked = source.replace(EXPORT, (match) => ' '.repeat(match.length));
  const head = new RegExp(`\\bfunction\\s+${mode}\\s*\\(`).exec(blanked);
  const entryFrom = head ? head.index + head[0].indexOf(mode, 'function'.length) : -1;
  const entry = head ? { from: entryFrom, to: entryFrom + mode.length } : null;
  const decl = new RegExp(`\\bfunction\\s+(${mode})\\s*\\(\\s*([A-Za-z_$][\\w$]*)?\\s*(:)?[^)]*\\)(\\s*)(\\{|:)?`).exec(blanked);
  const insertions: Insertion[] = [];
  if (decl) {
    const param = decl[2];
    // An unannotated single parameter gets the sample-derived type.
    if (param !== undefined && decl[3] === undefined) {
      const nameStart = decl.index + decl[0].indexOf(param, decl[0].indexOf('('));
      insertions.push({ at: nameStart + param.length, text: `: ${paramTypeFor(mode)}` });
    }
    // An unannotated return gets the contract type, so literals like 'host' stay literal.
    if (decl[5] === '{') {
      const close = decl.index + decl[0].length - 1 - (decl[4]?.length ?? 0);
      insertions.push({ at: close, text: `: ${returnTypeFor(mode)}` });
    }
  }
  return { ...withInsertions(blanked, insertions), entry };
}

/** Assigns the entry function to the contract signature; mismatches are reported. */
export function contractCheck(mode: EditorMode): string {
  return mode === 'process'
    ? 'const __dwContract: (row: Row) => Indicator | readonly Indicator[] | null | undefined | void = process;\n'
    : 'const __dwContract: (record: SourceRecord) => Label = classify;\n';
}

// Messages between the page and the TypeScript worker.
export type WorkerRequest =
  | { readonly type: 'init'; readonly libsUrl: string }
  | { readonly type: 'update'; readonly source: string; readonly mode: EditorMode; readonly declarations: string }
  | { readonly type: 'diagnose'; readonly id: number }
  | { readonly type: 'complete'; readonly id: number; readonly pos: number }
  | { readonly type: 'hover'; readonly id: number; readonly pos: number };

export interface WorkerDiagnostic {
  readonly from: number;
  readonly to: number;
  readonly severity: 'error' | 'warning';
  readonly message: string;
}

export interface WorkerCompletion {
  readonly label: string;
  readonly type: string;
  readonly detail?: string;
}

export type WorkerResponse =
  | { readonly type: 'ready' }
  | { readonly type: 'failed'; readonly message: string }
  | { readonly type: 'diagnostics'; readonly id: number; readonly items: readonly WorkerDiagnostic[] }
  | { readonly type: 'completions'; readonly id: number; readonly from: number; readonly items: readonly WorkerCompletion[] }
  | { readonly type: 'hover'; readonly id: number; readonly text: string | null };
