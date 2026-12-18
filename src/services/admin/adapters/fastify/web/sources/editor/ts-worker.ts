// Web Worker for the opt-in TypeScript check in the Dockwatch → Sources editor. esbuild
// bundles it as an IIFE served at /admin/sources-ts-worker.js. It is started only after
// the user confirms the download: it then loads the TypeScript compiler (a classic script
// defining the global `ts`) and the ES2020 lib declarations from the gateway, and runs a
// LanguageService over three in-memory files: the libs, the generated contract, and the
// user's source. Nothing leaves the browser; the worker never evaluates the source.

import type * as TS from 'typescript';
import {
  buildVirtualSource,
  contractCheck,
  type EditorMode,
  type VirtualSource,
  type WorkerCompletion,
  type WorkerDiagnostic,
  type WorkerRequest,
  type WorkerResponse,
} from './virtual-source.js';

interface WorkerScope {
  importScripts(...urls: string[]): void;
  postMessage(message: WorkerResponse): void;
  onmessage: ((event: { data: WorkerRequest }) => void) | null;
  ts?: typeof TS;
}

const scope = self as unknown as WorkerScope;
const TS_URL = '/admin/sources-ts/typescript.js';
const MAIN = '/main.ts';
const CONTRACT = '/contract.d.ts';
const CHECK = '/check.ts';

let ts: typeof TS | undefined;
let service: TS.LanguageService | undefined;
const files = new Map<string, { text: string; version: number }>();
let current: { virtual: VirtualSource; mode: EditorMode; source: string } | undefined;

function post(message: WorkerResponse): void {
  scope.postMessage(message);
}

function setFile(name: string, text: string): void {
  const prev = files.get(name);
  if (prev && prev.text === text) return;
  files.set(name, { text, version: (prev?.version ?? 0) + 1 });
}

function createService(api: typeof TS): TS.LanguageService {
  const options: TS.CompilerOptions = {
    target: api.ScriptTarget.ES2020,
    lib: [],
    noLib: true,
    strict: true,
    noImplicitAny: false,
    noEmit: true,
    allowJs: false,
    types: [],
    isolatedModules: false,
  };
  const host: TS.LanguageServiceHost = {
    getCompilationSettings: () => options,
    getScriptFileNames: () => [...files.keys()],
    getScriptVersion: name => String(files.get(name)?.version ?? 0),
    getScriptSnapshot: name => {
      const file = files.get(name);
      return file ? api.ScriptSnapshot.fromString(file.text) : undefined;
    },
    getCurrentDirectory: () => '/',
    getDefaultLibFileName: () => '/lib.d.ts',
    fileExists: name => files.has(name),
    readFile: name => files.get(name)?.text,
  };
  return api.createLanguageService(host, api.createDocumentRegistry());
}

async function init(libsUrl: string): Promise<void> {
  scope.importScripts(TS_URL);
  const api = scope.ts;
  if (!api) throw new Error('TypeScript did not load');
  const response = await fetch(libsUrl, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`lib declarations: HTTP ${response.status}`);
  const libs = await response.json() as Record<string, unknown>;
  for (const [name, text] of Object.entries(libs)) {
    if (typeof text === 'string' && /^lib\.[\w.]+\.d\.ts$/.test(name)) setFile(`/${name}`, text);
  }
  ts = api;
  service = createService(api);
}

function flatten(message: string | TS.DiagnosticMessageChain): string {
  return ts ? ts.flattenDiagnosticMessageText(message, '\n') : String(message);
}

function diagnostics(): WorkerDiagnostic[] {
  if (!service || !current) return [];
  const { virtual } = current;
  const out: WorkerDiagnostic[] = [];
  const realLength = current.source.length;
  const clamp = (p: number): number => Math.max(0, Math.min(realLength, p));
  for (const d of [...service.getSyntacticDiagnostics(MAIN), ...service.getSemanticDiagnostics(MAIN)]) {
    const start = d.start ?? 0;
    const from = clamp(virtual.toReal(start));
    const to = clamp(Math.max(from, virtual.toReal(start + (d.length ?? 0))));
    out.push({ from, to, severity: 'error', message: flatten(d.messageText) });
  }
  if (virtual.entry) {
    for (const d of service.getSemanticDiagnostics(CHECK)) {
      out.push({ ...virtual.entry, severity: 'warning', message: `Does not match the contract: ${flatten(d.messageText)}` });
    }
  }
  return out;
}

const KIND_TYPE: Readonly<Record<string, string>> = {
  property: 'property', method: 'method', function: 'function', var: 'variable', let: 'variable',
  const: 'constant', parameter: 'variable', 'local var': 'variable', keyword: 'keyword',
  interface: 'interface', type: 'type', class: 'class', enum: 'enum',
};

function completions(pos: number): { from: number; items: WorkerCompletion[] } {
  if (!service || !current) return { from: pos, items: [] };
  const vpos = current.virtual.toVirtual(pos);
  const info = service.getCompletionsAtPosition(MAIN, vpos, { includeCompletionsWithInsertText: true });
  const text = current.virtual.text;
  let start = vpos;
  while (start > 0 && /[\w$]/.test(text.charAt(start - 1))) start -= 1;
  const items = (info?.entries ?? [])
    .filter(e => !e.name.startsWith('__dw'))
    .slice(0, 300)
    .map((e): WorkerCompletion => ({ label: e.name, type: KIND_TYPE[e.kind] ?? 'text', ...(e.kindModifiers ? { detail: e.kindModifiers } : {}) }));
  return { from: current.virtual.toReal(start), items };
}

function hover(pos: number): string | null {
  if (!service || !current || !ts) return null;
  const info = service.getQuickInfoAtPosition(MAIN, current.virtual.toVirtual(pos));
  if (!info) return null;
  const head = ts.displayPartsToString(info.displayParts);
  const doc = ts.displayPartsToString(info.documentation);
  return doc ? `${head}\n\n${doc}` : head;
}

let initializing: Promise<void> | undefined;

scope.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === 'init') {
    initializing ??= init(msg.libsUrl).then(
      () => post({ type: 'ready' }),
      (error: unknown) => post({ type: 'failed', message: error instanceof Error ? error.message : 'TypeScript failed to load' }),
    );
    return;
  }
  if (!service) return;
  try {
    if (msg.type === 'update') {
      const virtual = buildVirtualSource(msg.source, msg.mode);
      current = { virtual, mode: msg.mode, source: msg.source };
      setFile(CONTRACT, msg.declarations);
      setFile(MAIN, virtual.text);
      setFile(CHECK, contractCheck(msg.mode));
    } else if (msg.type === 'diagnose') {
      post({ type: 'diagnostics', id: msg.id, items: diagnostics() });
    } else if (msg.type === 'complete') {
      post({ type: 'completions', id: msg.id, ...completions(msg.pos) });
    } else if (msg.type === 'hover') {
      post({ type: 'hover', id: msg.id, text: hover(msg.pos) });
    }
  } catch {
    if (msg.type === 'diagnose') post({ type: 'diagnostics', id: msg.id, items: [] });
    else if (msg.type === 'complete') post({ type: 'completions', id: msg.id, from: msg.pos, items: [] });
    else if (msg.type === 'hover') post({ type: 'hover', id: msg.id, text: null });
  }
};
