// Browser entrypoint for the Dockwatch → Sources code editor (/admin/sources-editor.js).
// esbuild bundles it as an IIFE. It replaces the wizard's `dw-wiz-classify` textarea with
// a CodeMirror TypeScript editor and keeps the textarea as the source of truth for the
// inline page script: every edit is written back and announced with an `input` event.
//
// - Lint: the gateway's source rules (shared module) plus parser syntax errors.
// - Contract panel and completion: `row` fields inferred from the pasted sample.
// - Opt-in TypeScript check: after the user confirms the download, a Web Worker runs a
//   full LanguageService with a `Row` type generated from the sample. Nothing is fetched
//   before that confirmation.
// The source is never evaluated in the browser; everything is rendered with textContent.

import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  hoverTooltip,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { Compartment, EditorState } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
  syntaxTree,
} from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { javascript } from '@codemirror/lang-javascript';
import { linter, lintGutter, forceLinting, type Diagnostic } from '@codemirror/lint';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { sandboxHints } from '../../../../../../dockwatch-sources/sandbox-catalog.js';
import { LABELS, checkSourceRules } from '../../../../../../dockwatch-sources/source-rules.js';
import { EDITOR_HIGHLIGHT } from './highlight-style.js';
import { contractDeclarations, fieldsAt, inferShape, listFields, type Shape } from './infer-row.js';
import type { EditorMode, WorkerCompletion, WorkerDiagnostic, WorkerRequest, WorkerResponse } from './virtual-source.js';

interface WizardContext {
  mode: 'process' | 'classify' | 'map';
  mapping?: { attributes?: Record<string, string>; externalId?: string };
}
interface SampleRecord { raw: unknown; kind: string; value: string }
interface WizardBridge { context(): WizardContext; records(): SampleRecord[] }

const KINDS = ['host', 'package'] as const;
const IDENT_PATH = /[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\.[\w$]*$/;
const WORKER_TIMEOUT_MS = 8_000;

const EDITOR_THEME = EditorView.theme({
  '&': { backgroundColor: 'var(--background)', color: 'var(--foreground)', fontSize: '0.75rem', border: '1px solid var(--border)', borderRadius: '0.5rem' },
  '&.cm-focused': { outline: '1px solid var(--border-strong)' },
  '.cm-scroller': { minHeight: '220px', maxHeight: '420px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
  '.cm-content': { caretColor: 'var(--foreground)', padding: '0.6rem 0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--foreground)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'var(--accent)' },
  '.cm-gutters': { backgroundColor: 'var(--card)', color: 'var(--faint)', borderRight: '1px solid var(--border)' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in oklab, var(--primary) 6%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--secondary)', color: 'var(--muted-foreground)' },
  '.cm-tooltip': { backgroundColor: 'var(--card)', color: 'var(--foreground)', border: '1px solid var(--border-strong)' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--accent)', color: 'var(--foreground)' },
  '.cm-tooltip-hover': { maxWidth: '36rem', whiteSpace: 'pre-wrap', fontFamily: 'ui-monospace, monospace', padding: '0.35rem 0.5rem' },
  '.cm-diagnostic': { whiteSpace: 'pre-wrap' },
  '&.cm-editor.cm-readonly': { opacity: '0.6' },
}, { dark: true });

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// ---- TypeScript worker (opt-in) --------------------------------------------------------

type TsState = 'off' | 'loading' | 'ready' | 'failed';

class TsClient {
  state: TsState = 'off';
  private worker: Worker | undefined;
  private nextId = 1;
  private pending = new Map<number, (msg: WorkerResponse) => void>();
  constructor(private readonly onState: (state: TsState, detail?: string) => void) {}

  start(): void {
    if (this.worker) return;
    this.set('loading');
    try {
      this.worker = new Worker('/admin/sources-ts-worker.js');
    } catch {
      this.set('failed', 'The browser could not start the worker.');
      return;
    }
    this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => this.receive(event.data);
    this.worker.onerror = () => this.fail('The TypeScript worker stopped.');
    this.post({ type: 'init', libsUrl: '/admin/sources-ts/libs.json' });
  }

  private set(state: TsState, detail?: string): void {
    this.state = state;
    this.onState(state, detail);
  }

  private fail(detail: string): void {
    this.worker?.terminate();
    this.worker = undefined;
    for (const resolve of this.pending.values()) resolve({ type: 'failed', message: detail });
    this.pending.clear();
    this.set('failed', detail);
  }

  private receive(msg: WorkerResponse): void {
    if (msg.type === 'ready') { this.set('ready'); return; }
    if (msg.type === 'failed') { this.fail(msg.message); return; }
    const resolve = this.pending.get(msg.id);
    if (resolve) { this.pending.delete(msg.id); resolve(msg); }
  }

  private post(msg: WorkerRequest): void {
    this.worker?.postMessage(msg);
  }

  update(source: string, mode: EditorMode, declarations: string): void {
    if (this.state === 'ready') this.post({ type: 'update', source, mode, declarations });
  }

  private request(build: (id: number) => WorkerRequest): Promise<WorkerResponse | null> {
    if (this.state !== 'ready') return Promise.resolve(null);
    const id = this.nextId++;
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.pending.delete(id); resolve(null); }, WORKER_TIMEOUT_MS);
      this.pending.set(id, msg => { clearTimeout(timer); resolve(msg); });
      this.post(build(id));
    });
  }

  async diagnose(): Promise<readonly WorkerDiagnostic[]> {
    const msg = await this.request(id => ({ type: 'diagnose', id }));
    return msg?.type === 'diagnostics' ? msg.items : [];
  }

  async complete(pos: number): Promise<{ from: number; items: readonly WorkerCompletion[] } | null> {
    const msg = await this.request(id => ({ type: 'complete', id, pos }));
    return msg?.type === 'completions' ? msg : null;
  }

  async hover(pos: number): Promise<string | null> {
    const msg = await this.request(id => ({ type: 'hover', id, pos }));
    return msg?.type === 'hover' ? msg.text : null;
  }
}

// ---- Editor -----------------------------------------------------------------------------

function mount(textarea: HTMLTextAreaElement, bridge: WizardBridge): void {
  let mode: EditorMode | 'map' = 'process';
  let rowShape: Shape = inferShape([]);
  let recordShape: Shape = inferShape([]);
  let attributeKeys: string[] = [];

  const editable = new Compartment();
  const host = el('div', 'min-w-0');
  const panel = el('div', 'mt-2 rounded-lg border border-border bg-card p-2.5 text-xs');
  const toolbar = el('div', 'mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground');
  const tsButton = el('button', 'rounded-md border border-border px-2 py-1 text-xs hover:bg-secondary', 'Enable type checking (TypeScript)');
  tsButton.type = 'button';
  const tsStatus = el('span', '');
  toolbar.append(tsButton, tsStatus);
  textarea.classList.add('hidden');
  textarea.after(host, toolbar, panel);

  const ts = new TsClient((state, detail) => {
    tsButton.disabled = state === 'loading' || state === 'ready';
    tsButton.classList.toggle('hidden', state === 'ready');
    tsStatus.className = state === 'failed' ? 'text-destructive' : state === 'ready' ? 'text-success' : '';
    tsStatus.textContent = state === 'loading' ? 'Downloading TypeScript…'
      : state === 'ready' ? 'TypeScript check on: real types, errors and completions from the sample.'
        : state === 'failed' ? `TypeScript check unavailable: ${detail ?? 'unknown error'}` : '';
    if (state === 'ready') { pushToWorker(); forceLinting(view); }
  });

  tsButton.addEventListener('click', () => {
    const ok = window.confirm(
      'Type checking downloads the TypeScript compiler (about 2–3 MB compressed, ~9 MB unpacked) '
      + 'into this browser tab and runs it locally. It is not downloaded until you agree. Continue?',
    );
    if (ok) ts.start();
  });

  const editorMode = (): EditorMode => (mode === 'classify' ? 'classify' : 'process');
  const rootName = (): string => (editorMode() === 'process' ? 'row' : 'record');

  function pushToWorker(): void {
    ts.update(view.state.doc.toString(), editorMode(), contractDeclarations(rowShape, attributeKeys));
  }

  const lint = linter(async (v): Promise<Diagnostic[]> => {
    if (mode === 'map') return [];
    const source = v.state.doc.toString();
    const out: Diagnostic[] = checkSourceRules(source, editorMode()).map(r => ({
      from: r.from, to: Math.max(r.from, r.to), severity: 'error', message: r.message, source: 'gateway rules',
    }));
    for (const h of sandboxHints(source).slice(0, 50)) {
      out.push({ from: h.from, to: Math.max(h.from, h.to), severity: h.severity, message: h.message, source: 'sandbox' });
    }
    syntaxTree(v.state).iterate({
      enter: node => {
        if (!node.type.isError || out.length > 50) return;
        out.push({ from: node.from, to: Math.max(node.from, node.to), severity: 'error', message: 'Syntax error', source: 'parser' });
      },
    });
    if (ts.state === 'ready') {
      pushToWorker();
      const len = v.state.doc.length;
      for (const d of await ts.diagnose()) {
        const from = Math.min(d.from, len);
        out.push({ from, to: Math.min(Math.max(from, d.to), len), severity: d.severity, message: d.message, source: 'TypeScript' });
      }
    }
    return out;
  }, { delay: 400 });

  async function complete(ctx: CompletionContext): Promise<CompletionResult | null> {
    if (mode === 'map') return null;
    if (ts.state === 'ready') {
      pushToWorker();
      const res = await ts.complete(ctx.pos);
      if (res && (res.items.length > 0 || ctx.explicit)) {
        return {
          from: res.from,
          options: res.items.map((i): Completion => ({ label: i.label, type: i.type, ...(i.detail ? { detail: i.detail } : {}) })),
          validFor: /^[\w$]*$/,
        };
      }
    }
    return sampleCompletions(ctx);
  }

  function sampleCompletions(ctx: CompletionContext): CompletionResult | null {
    const quoted = ctx.matchBefore(/['"][a-z]*$/);
    if (quoted) {
      return {
        from: quoted.from + 1,
        options: [
          ...LABELS.map((l): Completion => ({ label: l, type: 'enum', detail: 'label' })),
          ...KINDS.map((k): Completion => ({ label: k, type: 'enum', detail: 'kind' })),
        ],
        validFor: /^[a-z]*$/,
      };
    }
    const word = ctx.matchBefore(IDENT_PATH);
    if (!word) return null;
    const parts = word.text.split('.');
    const prefix = parts.pop() ?? '';
    const [head, ...path] = parts;
    if (head !== paramName()) return null;
    const shape = editorMode() === 'process' ? rowShape : recordShape;
    const fields = fieldsAt(shape, path);
    if (fields.length === 0) return null;
    return {
      from: word.to - prefix.length,
      options: fields.map((f): Completion => ({
        label: f.key,
        type: 'property',
        detail: `${f.type}${f.optional ? ' (optional)' : ''}`,
        ...(f.example === undefined ? {} : { info: `e.g. ${f.example}` }),
        ...(/^[A-Za-z_$][\w$]*$/.test(f.key) ? {} : {
          apply: (view: EditorView, _c: Completion, from: number, to: number) => {
            const access = `[${JSON.stringify(f.key)}]`;
            view.dispatch({ changes: { from: from - 1, to, insert: access }, selection: { anchor: from - 1 + access.length } });
          },
        }),
      })),
      validFor: /^[\w$]*$/,
    };
  }

  function paramName(): string {
    const m = new RegExp(`\\bfunction\\s+${editorMode()}\\s*\\(\\s*([A-Za-z_$][\\w$]*)`).exec(view.state.doc.toString());
    return m?.[1] ?? rootName();
  }

  const hover = hoverTooltip(async (_v, pos) => {
    if (ts.state !== 'ready') return null;
    pushToWorker();
    const text = await ts.hover(pos);
    if (!text) return null;
    return { pos, create: () => ({ dom: el('div', '', text) }) };
  });

  let syncing = false;
  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: textarea.value,
      extensions: [
        lineNumbers(), foldGutter(), lintGutter(), highlightSpecialChars(), history(), drawSelection(),
        indentOnInput(), bracketMatching(), closeBrackets(), highlightActiveLine(), highlightActiveLineGutter(),
        highlightSelectionMatches(), syntaxHighlighting(EDITOR_HIGHLIGHT),
        javascript({ typescript: true }), lint, hover,
        autocompletion({ override: [complete], activateOnTyping: true }),
        keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...foldKeymap, ...searchKeymap, ...completionKeymap, indentWithTab]),
        EditorView.lineWrapping, EDITOR_THEME,
        editable.of(EditorView.editable.of(true)),
        EditorView.contentAttributes.of({ 'aria-label': 'User TypeScript function', spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off' }),
        EditorView.updateListener.of(update => {
          if (!update.docChanged || syncing) return;
          textarea.value = update.state.doc.toString();
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
        }),
      ],
    }),
  });

  function insertAtCursor(text: string): void {
    const { from, to } = view.state.selection.main;
    view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, scrollIntoView: true });
    view.focus();
  }

  function chip(label: string, detail: string, insert: string, title?: string): HTMLButtonElement {
    const b = el('button', 'inline-flex max-w-full items-baseline gap-1.5 rounded border border-border px-1.5 py-0.5 text-left font-mono hover:bg-secondary');
    b.type = 'button';
    b.title = title ?? `Insert ${insert}`;
    b.append(el('span', 'truncate text-foreground', label), el('span', 'shrink-0 text-muted-foreground', detail));
    b.addEventListener('click', () => insertAtCursor(insert));
    return b;
  }

  function section(title: string, note?: string): HTMLDivElement {
    const s = el('div', 'mb-2 last:mb-0');
    s.append(el('div', 'mb-1 font-medium text-muted-foreground', title));
    if (note) s.append(el('div', 'mb-1 text-faint', note));
    return s;
  }

  function renderPanel(): void {
    panel.replaceChildren();
    panel.classList.toggle('hidden', mode === 'map');
    if (mode === 'map') return;
    const wrap = (nodes: HTMLElement[]): HTMLDivElement => {
      const d = el('div', 'flex flex-wrap gap-1');
      d.append(...nodes);
      return d;
    };
    if (mode === 'process') {
      const fields = listFields(rowShape, paramName());
      const input = section('Input: row (inferred from the sample)', fields.length === 0 ? 'Paste a JSON / JSONL / CSV sample above to see its fields.' : 'Click a field to insert it.');
      input.append(wrap(fields.slice(0, 80).map(f => chip(
        f.access, `${f.type}${f.optional ? '?' : ''}`, f.access, f.example === undefined ? undefined : `e.g. ${f.example}`,
      ))));
      const output = section('Output: return one indicator, an array of them, or null', 'label is optional; a missing or invalid one becomes "unknown". At most 256 per row.');
      output.append(wrap([
        chip("{ kind: 'host', value, label }", 'Indicator', "{ kind: 'host', value: , label: 'suspicious' }"),
        chip('kind', KINDS.join(' | '), "'host'"),
        ...LABELS.map(l => chip(`'${l}'`, 'label', `'${l}'`)),
      ]));
      panel.append(input, output);
    } else {
      const fields = listFields(recordShape, paramName());
      const input = section('Input: record (after the field mapping)', 'Attributes come from the mapping in step 2.');
      input.append(wrap(fields.map(f => chip(f.access, `${f.type}${f.optional ? '?' : ''}`, f.access))));
      const output = section('Output: return one label');
      output.append(wrap(LABELS.map(l => chip(`'${l}'`, 'label', `'${l}'`))));
      panel.append(input, output);
    }
  }

  function refreshContext(): void {
    let ctx: WizardContext;
    let records: SampleRecord[];
    try {
      ctx = bridge.context();
      records = bridge.records();
    } catch {
      return;
    }
    mode = ctx.mode;
    attributeKeys = Object.keys(ctx.mapping?.attributes ?? {}).slice(0, 8);
    rowShape = inferShape(records.map(r => r.raw));
    const first = records[0];
    const attributes = Object.fromEntries(attributeKeys.map(k => [k, '']));
    const synthetic: Record<string, unknown> = { kind: first?.kind ?? 'host', value: first?.value ?? 'example.com', attributes };
    if (ctx.mapping?.externalId) synthetic.externalId = '';
    recordShape = inferShape([synthetic]);
    view.dispatch({ effects: editable.reconfigure(EditorView.editable.of(!textarea.disabled && mode !== 'map')) });
    view.dom.classList.toggle('cm-readonly', textarea.disabled || mode === 'map');
    toolbar.classList.toggle('hidden', mode === 'map');
    renderPanel();
    pushToWorker();
    forceLinting(view);
  }

  function reloadFromTextarea(): void {
    const value = textarea.value;
    if (value === view.state.doc.toString()) return;
    syncing = true;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
    syncing = false;
  }

  document.addEventListener('dw-wiz-code-set', reloadFromTextarea);
  let pending = 0;
  document.addEventListener('dw-wiz-context', () => {
    clearTimeout(pending);
    pending = window.setTimeout(refreshContext, 150);
  });
  refreshContext();
}

function boot(): void {
  const textarea = document.getElementById('dw-wiz-classify');
  const bridge = (window as unknown as { __dwWiz?: WizardBridge }).__dwWiz;
  if (!(textarea instanceof HTMLTextAreaElement) || !bridge) return;
  mount(textarea, bridge);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
