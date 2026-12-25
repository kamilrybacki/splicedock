import { newQuickJSWASMModule, type QuickJSContext, type QuickJSDeferredPromise, type QuickJSHandle, type QuickJSRuntime } from 'quickjs-emscripten';
import type { McpToolDef } from '../../../../contracts/internal/mcp/tool.js';
import type { ToolResult } from '../../../../contracts/outbound/tool-result.js';
import { codeModeDef, type CodeDispatch, type CodeExecutor } from '../../base.js';

export interface QuickJsLimits {
  /** Wall-clock budget for a whole run, including time spent waiting for tools. */
  wallMs: number;
  /** Longest uninterrupted stretch of guest execution. */
  cpuBurstMs: number;
  /** Cumulative guest execution across the run; time awaiting tools is not counted. */
  cpuTotalMs: number;
  memoryBytes: number;
  stackBytes: number;
  maxCalls: number;
  maxConcurrentCalls: number;
  maxNameBytes: number;
  maxArgsBytes: number;
  maxToolResultBytes: number;
  maxResultBytes: number;
  maxErrorChars: number;
  /** Scripts running at once in this process; further runs are refused, not queued. */
  maxConcurrentRuns: number;
}

export const DEFAULT_LIMITS: Readonly<QuickJsLimits> = {
  wallMs: 30_000,
  cpuBurstMs: 1000,
  cpuTotalMs: 5000,
  memoryBytes: 16 * 1024 * 1024,
  // Low enough that QuickJS notices a runaway recursion itself, as an error the script can
  // catch. Above about 400 KiB the stack of the host process runs out first.
  stackBytes: 320 * 1024,
  maxCalls: 50,
  maxConcurrentCalls: 4,
  maxNameBytes: 256,
  maxArgsBytes: 1024 * 1024,
  maxToolResultBytes: 4 * 1024 * 1024,
  maxResultBytes: 64 * 1024,
  maxErrorChars: 1024,
  maxConcurrentRuns: 8,
};

const MAX_CODE_BYTES = 65536;

type Reason = 'cpu' | 'timeout' | 'cancelled';
const REASON_TEXT: Record<Reason, string> = {
  cpu: 'CPU budget exceeded',
  timeout: 'workflow timed out; operations may have completed',
  cancelled: 'workflow cancelled; operations may have completed',
};

type TraceEntry = { name: string; status: string; duration_ms: number };

/** Trusted guest helper, evaluated before any guest code: turns a thrown value
 *  into text without relying on anything the script could have patched. */
const ERROR_TEXT_HELPER = `(() => {
  const text = String;
  return function (error) {
    try {
      const value = error !== null && typeof error === 'object' ? error.message : error;
      return text(value === undefined ? 'workflow rejected' : value);
    } catch (_) { return 'workflow failed'; }
  };
})()`;

const now = (): number => performance.now();

/** Set when the WebAssembly module itself failed, as opposed to the script in it. Nothing in it
 *  can be trusted or disposed after that; the module is dropped with the run. */
interface Sandbox { failure?: string }

const failureOf = (error: unknown): string | undefined => {
  if (error instanceof RangeError) return 'stack overflow';
  return error instanceof WebAssembly.RuntimeError ? 'the sandbox failed' : undefined;
};

interface Budget {
  /** Runs `fn` as guest execution; nested calls join the outer slice. */
  timed<T>(fn: () => T): T;
  fail(why: Reason): never;
  reason(): Reason | undefined;
  /** Throws once the run was cancelled, timed out or spent its CPU budget. */
  assertAlive(): void;
}

function createBudget(runtime: QuickJSRuntime, limits: QuickJsLimits, signal: AbortSignal, sandbox: Sandbox): Budget {
  const wallDeadline = now() + limits.wallMs;
  let reason: Reason | undefined;
  let cpuUsed = 0;
  let sliceStart = 0;
  let burstDeadline = 0;
  let inSlice = false;

  runtime.setInterruptHandler(() => {
    const t = now();
    let hit: Reason | undefined;
    if (signal.aborted) hit = 'cancelled';
    else if (t >= wallDeadline) hit = 'timeout';
    else if (inSlice && (t >= burstDeadline || cpuUsed + (t - sliceStart) >= limits.cpuTotalMs)) hit = 'cpu';
    if (hit) reason ??= hit;
    return hit !== undefined;
  });

  const fail = (why: Reason): never => {
    reason ??= why;
    throw new Error(REASON_TEXT[why]);
  };
  const timed = <T>(fn: () => T): T => {
    const outer = !inSlice;
    if (outer) {
      sliceStart = now();
      burstDeadline = sliceStart + limits.cpuBurstMs;
      inSlice = true;
    }
    try {
      return fn();
    } catch (error) {
      sandbox.failure ??= failureOf(error);
      throw error;
    } finally {
      if (outer) {
        cpuUsed += now() - sliceStart;
        inSlice = false;
      }
    }
  };
  const assertAlive = (): void => {
    if (sandbox.failure) throw new Error(sandbox.failure);
    if (signal.aborted) fail('cancelled');
    if (now() >= wallDeadline) fail('timeout');
    if (cpuUsed >= limits.cpuTotalMs) fail('cpu');
  };
  return { timed, fail, reason: () => reason, assertAlive };
}

interface Codec {
  decode(text: string): QuickJSHandle;
  encode(handle: QuickJSHandle): string | undefined;
  errorText(error: QuickJSHandle): string;
}

/** JSON and error-text conversion through functions captured before guest code
 *  runs, so a script patching `JSON` or `String` cannot change what the host sees. */
function createCodec(vm: QuickJSContext, budget: Budget, limits: QuickJsLimits, own: (h: QuickJSHandle) => QuickJSHandle): Codec {
  const jsonObject = own(vm.getProp(vm.global, 'JSON'));
  const parseFn = own(vm.getProp(jsonObject, 'parse'));
  const stringifyFn = own(vm.getProp(jsonObject, 'stringify'));
  const errorFn = own(vm.unwrapResult(vm.evalCode(ERROR_TEXT_HELPER)));

  const decode = (text: string): QuickJSHandle => {
    const source = vm.newString(text);
    try {
      const out = budget.timed(() => vm.callFunction(parseFn, vm.undefined, source));
      if (out.error) {
        out.error.dispose();
        throw new Error('result is not valid JSON');
      }
      return out.value;
    } finally {
      source.dispose();
    }
  };
  const encode = (handle: QuickJSHandle): string | undefined => {
    const out = budget.timed(() => vm.callFunction(stringifyFn, vm.undefined, handle));
    if (out.error) {
      out.error.dispose();
      return undefined;
    }
    const text = vm.typeof(out.value) === 'string' ? vm.getString(out.value) : undefined;
    out.value.dispose();
    return text;
  };
  const errorText = (error: QuickJSHandle): string => {
    try {
      const out = budget.timed(() => vm.callFunction(errorFn, vm.undefined, error));
      if (out.error) {
        out.error.dispose();
        return 'workflow failed';
      }
      const text = vm.typeof(out.value) === 'string' ? vm.getString(out.value) : 'workflow failed';
      out.value.dispose();
      return text.slice(0, limits.maxErrorChars);
    } finally {
      error.dispose();
    }
  };
  return { decode, encode, errorText };
}

interface RunInput {
  vm: QuickJSContext;
  runtime: QuickJSRuntime;
  limits: QuickJsLimits;
  code: string;
  catalog: () => McpToolDef[];
  dispatch: CodeDispatch;
  signal: AbortSignal;
  trace: TraceEntry[];
  sandbox: Sandbox;
}

/** Runs one script. Every handle created here is disposed before returning, so
 *  the caller can dispose the context and runtime without tripping QuickJS's
 *  leak assertion (which aborts the whole process). */
async function runScript(input: RunInput): Promise<unknown> {
  const { vm, runtime, limits, code, catalog, dispatch, signal, trace, sandbox } = input;
  const budget = createBudget(runtime, limits, signal, sandbox);
  const owned: QuickJSHandle[] = [];
  const own = (handle: QuickJSHandle): QuickJSHandle => { owned.push(handle); return handle; };
  const pending = new Set<QuickJSDeferredPromise>();
  const queue: Array<() => void> = [];
  let closed = false;
  let active = 0;
  let count = 0;

  try {
    const codec = createCodec(vm, budget, limits, own);

    const evalGuest = (source: string): QuickJSHandle => {
      const out = budget.timed(() => vm.evalCode(source));
      if (out.error) throw new Error(codec.errorText(out.error));
      return out.value;
    };
    const readArgs = (handle: QuickJSHandle | undefined): Record<string, unknown> => {
      if (handle === undefined || vm.typeof(handle) === 'undefined') return {};
      if (vm.typeof(handle) !== 'object') throw new Error('arguments must be an object');
      const text = codec.encode(handle);
      if (text === undefined) throw new Error('arguments are not serializable');
      if (Buffer.byteLength(text) > limits.maxArgsBytes) throw new Error('arguments exceed the size limit');
      const parsed: unknown = JSON.parse(text);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('arguments must be an object');
      return parsed as Record<string, unknown>;
    };
    const deliver = (deferred: QuickJSDeferredPromise, result: ToolResult): void => {
      const text = JSON.stringify(result);
      if (Buffer.byteLength(text) > limits.maxToolResultBytes) throw new Error('tool result exceeds the size limit');
      const handle = codec.decode(text);
      deferred.resolve(handle);
      handle.dispose();
    };

    const list = vm.newFunction('list', () => codec.decode(JSON.stringify(catalog().map(({ name, description }) => ({ name, description })))));
    const search = vm.newFunction('search', (query?: QuickJSHandle) => {
      if (query === undefined || vm.typeof(query) !== 'string') throw new Error('query must be a string');
      const terms = vm.getString(query).toLowerCase().split(/\s+/).filter(Boolean);
      return codec.decode(JSON.stringify(catalog().filter(tool => terms.every(term => `${tool.name} ${tool.description ?? ''}`.toLowerCase().includes(term)))));
    });
    const call = vm.newFunction('call', (nameHandle?: QuickJSHandle, argsHandle?: QuickJSHandle) => {
      if (nameHandle === undefined || vm.typeof(nameHandle) !== 'string') throw new Error('tool name must be a string');
      const name = vm.getString(nameHandle);
      if (Buffer.byteLength(name) > limits.maxNameBytes) throw new Error('tool name is too long');
      if (name === codeModeDef.name) throw new Error('recursive Code Mode is forbidden');
      const args = readArgs(argsHandle);
      if (++count > limits.maxCalls) throw new Error('tool call limit exceeded');
      const deferred = vm.newPromise();
      pending.add(deferred);
      const run = async (): Promise<void> => {
        if (closed) return;
        active++;
        const start = Date.now();
        const entry: TraceEntry = { name, status: 'running', duration_ms: 0 };
        trace.push(entry);
        try {
          const result = await dispatch(name, args, signal);
          entry.status = result.isError ? 'error' : 'ok';
          if (!closed) deliver(deferred, result);
        } catch {
          entry.status = 'error';
          if (!closed) {
            const error = vm.newError('tool call failed');
            deferred.reject(error);
            error.dispose();
          }
        } finally {
          entry.duration_ms = Date.now() - start;
          active--;
          if (!closed) queue.shift()?.();
        }
      };
      if (active < limits.maxConcurrentCalls) void run(); else queue.push(() => { void run(); });
      return deferred.handle;
    });

    const api = own(vm.newObject());
    for (const [name, handle] of [['list', list], ['search', search], ['call', call]] as const) {
      vm.setProp(api, name, handle);
      handle.dispose();
    }
    vm.setProp(vm.global, 'tools', api);

    const promise = own(evalGuest(`(async () => {\n${code}\n})()`));
    while (true) {
      budget.assertAlive();
      const jobs = budget.timed(() => runtime.executePendingJobs());
      if (jobs.error) throw new Error(codec.errorText(jobs.error));
      // A failure inside a host function reaches the script as an ordinary error. Do not trust its result.
      if (sandbox.failure) throw new Error(sandbox.failure);
      const state = vm.getPromiseState(promise);
      if (state.type === 'fulfilled') {
        const text = codec.encode(state.value);
        state.value.dispose();
        if (text !== undefined && Buffer.byteLength(text) > limits.maxResultBytes) throw new Error('result exceeds 64 KiB');
        if (active || queue.length) throw new Error('workflow returned with unawaited calls; operations may have completed');
        return text === undefined ? null : JSON.parse(text);
      }
      if (state.type === 'rejected') throw new Error(codec.errorText(state.error));
      await new Promise(resolve => setTimeout(resolve, 1));
    }
  } catch (error) {
    const reason = budget.reason();
    const message = sandbox.failure ?? (error instanceof Error ? error.message : 'workflow failed');
    throw new Error(reason ? REASON_TEXT[reason] : message.slice(0, limits.maxErrorChars), { cause: error });
  } finally {
    closed = true;
    queue.length = 0;
    if (!sandbox.failure) {
      for (const deferred of pending) deferred.dispose();
      for (const handle of owned.reverse()) handle.dispose();
    }
  }
}

/** Builds a Code Mode executor. Limits are injectable so tests can use small
 *  budgets; the admission counter is per executor (and so per process for the
 *  shared default). */
export function createQuickJsExecutor(overrides: Partial<QuickJsLimits> = {}): CodeExecutor {
  const limits: QuickJsLimits = { ...DEFAULT_LIMITS, ...overrides };
  let runs = 0;

  return async (code, catalog, dispatch, signal) => {
    const trace: TraceEntry[] = [];
    const envelope = (result: unknown, error?: string): ToolResult => {
      const data = { result, calls: trace, ...(error ? { error } : {}) };
      return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, ...(error ? { isError: true } : {}) };
    };
    if (typeof code !== 'string' || Buffer.byteLength(code) > MAX_CODE_BYTES) return envelope(null, 'code must be a string of at most 65536 bytes');
    if (runs >= limits.maxConcurrentRuns) return envelope(null, 'Code Mode is busy: too many scripts are running; retry shortly');
    runs++;

    // Scoped to this run: aborts on cancellation, on a deadline and when the run ends.
    const run = new AbortController();
    const relay = (): void => run.abort();
    if (signal?.aborted) run.abort(); else signal?.addEventListener('abort', relay, { once: true });
    const sandbox: Sandbox = {};
    try {
      // A module of its own takes a few milliseconds. In a shared one, a script that breaks the
      // module (a native stack overflow does) would change the results of every later script.
      const module = await newQuickJSWASMModule();
      const runtime = module.newRuntime();
      try {
        runtime.setMemoryLimit(limits.memoryBytes);
        runtime.setMaxStackSize(limits.stackBytes);
        const vm = runtime.newContext();
        try {
          const result = await runScript({ vm, runtime, limits, code, catalog, dispatch, signal: run.signal, trace, sandbox });
          return envelope(result);
        } finally {
          if (!sandbox.failure) vm.dispose();
        }
      } finally {
        if (!sandbox.failure) runtime.dispose();
      }
    } catch (error) {
      return envelope(null, error instanceof Error ? error.message : 'workflow failed');
    } finally {
      signal?.removeEventListener('abort', relay);
      run.abort();
      runs--;
    }
  };
}

export const executeCode: CodeExecutor = createQuickJsExecutor();
