// QuickJS sandbox for a custom source's `classify(record)` (ADR 0018, "Processors:
// sandboxed TypeScript"). The engine and the limits pattern mirror Code Mode's executor
// without importing it (Code Mode is a separate service). The classifier is untrusted code
// and the record is untrusted data, so nothing here logs or echoes either; only fixed text,
// counts and validated labels leave this module.

import {
  getQuickJS,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSWASMModule,
} from 'quickjs-emscripten';
import { LABELS, type Label } from '../definition.js';

export interface SandboxLimits {
  readonly memoryBytes?: number;
  readonly perRecordMs?: number;
  readonly totalMs?: number;
  readonly maxRecords?: number;
  readonly loadMs?: number;
}

export interface ClassifierStats {
  readonly calls: number;
  readonly errors: number;
  readonly timeouts: number;
}

export interface ClassifierSandbox {
  classify(record: unknown): Label;
  stats(): ClassifierStats;
  dispose(): void;
}

interface ResolvedLimits {
  readonly memoryBytes: number;
  readonly stackBytes: number;
  readonly perRecordMs: number;
  readonly totalMs: number;
  readonly loadMs: number;
  readonly maxRecords: number;
}

interface Instance {
  readonly runtime: QuickJSRuntime;
  readonly vm: QuickJSContext;
  readonly classify: QuickJSHandle;
  readonly jsonParse: QuickJSHandle;
}

const DEFAULTS = {
  memoryBytes: 16 * 1024 * 1024,
  stackBytes: 512 * 1024,
  perRecordMs: 50,
  totalMs: 5_000,
  // Loading runs the source's top-level code once; it is not a per-record budget, and a
  // CPU-starved host must not turn a valid load into a failure.
  loadMs: 1_000,
  maxRecords: 200_000,
} as const;

const MAX_RECORD_BYTES = 16 * 1024;
const LABEL_SET: ReadonlySet<string> = new Set(LABELS);

function resolveLimits(overrides: SandboxLimits): ResolvedLimits {
  return {
    memoryBytes: overrides.memoryBytes ?? DEFAULTS.memoryBytes,
    stackBytes: DEFAULTS.stackBytes,
    perRecordMs: overrides.perRecordMs ?? DEFAULTS.perRecordMs,
    totalMs: overrides.totalMs ?? DEFAULTS.totalMs,
    loadMs: overrides.loadMs ?? DEFAULTS.loadMs,
    maxRecords: overrides.maxRecords ?? DEFAULTS.maxRecords,
  };
}

/** JSON-serialises the host-side record inside a 16 KiB cap; over cap or unserialisable => undefined. */
function serializeRecord(record: unknown): string | undefined {
  let text: string;
  try {
    const encoded = JSON.stringify(record);
    if (typeof encoded !== 'string') return undefined;
    text = encoded;
  } catch {
    return undefined;
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_RECORD_BYTES) return undefined;
  return text;
}

function disposeInstance(instance: Instance | null): void {
  if (instance === null) return;
  try {
    instance.classify.dispose();
  } catch {
    /* a poisoned runtime may already have freed its handles */
  }
  try {
    instance.jsonParse.dispose();
  } catch {
    /* ignore */
  }
  try {
    instance.vm.dispose();
  } catch {
    /* ignore */
  }
  try {
    instance.runtime.dispose();
  } catch {
    /* ignore */
  }
}

function buildInstance(
  module: QuickJSWASMModule,
  js: string,
  limits: ResolvedLimits,
  interrupt: () => boolean,
): Instance {
  const runtime = module.newRuntime();
  runtime.setMemoryLimit(limits.memoryBytes);
  runtime.setMaxStackSize(limits.stackBytes);
  runtime.setInterruptHandler(interrupt);
  let vm: QuickJSContext | undefined;
  try {
    vm = runtime.newContext();
    const globalJson = vm.getProp(vm.global, 'JSON');
    const jsonParse = vm.getProp(globalJson, 'parse');
    globalJson.dispose();
    const evaluated = vm.evalCode(js);
    if (evaluated.error !== undefined) {
      evaluated.error.dispose();
      jsonParse.dispose();
      throw new Error('classifier failed to load');
    }
    evaluated.value.dispose();
    const classify = vm.getProp(vm.global, 'classify');
    if (vm.typeof(classify) !== 'function') {
      classify.dispose();
      jsonParse.dispose();
      throw new Error('classify function missing');
    }
    return { runtime, vm, classify, jsonParse };
  } catch (error) {
    vm?.dispose();
    runtime.dispose();
    throw error;
  }
}

export async function createClassifierSandbox(
  js: string,
  overrides: SandboxLimits = {},
): Promise<ClassifierSandbox> {
  const limits = resolveLimits(overrides);
  const module = await getQuickJS();
  let instance: Instance | null = null;
  let disposed = false;
  let calls = 0;
  let errors = 0;
  let timeouts = 0;
  let usedMs = 0;
  let deadline = Number.POSITIVE_INFINITY;
  let interrupted = false;
  let inCall = false;

  const interrupt = (): boolean => {
    if (!inCall) return false;
    if (Date.now() >= deadline) {
      interrupted = true;
      return true;
    }
    return false;
  };

  const rebuild = (): void => {
    disposeInstance(instance);
    instance = null;
    // Top-level code runs again on rebuild, so it needs the same deadline as the first load
    // (Math.random/Date make a load that passed once able to loop the next time).
    // A rebuild is charged to the total budget, otherwise a source that burns the whole load
    // allowance on every rebuild multiplies the main-thread time it can consume.
    const started = Date.now();
    inCall = true;
    deadline = started + Math.min(limits.loadMs, Math.max(0, limits.totalMs - usedMs));
    try {
      instance = buildInstance(module, js, limits, interrupt);
    } catch {
      instance = null;
    } finally {
      inCall = false;
      usedMs += Date.now() - started;
    }
  };

  const invoke = (text: string): Label | null => {
    const inst = instance;
    if (inst === null) throw new Error('no instance');
    const argument = inst.vm.newString(text);
    let recordHandle: QuickJSHandle | undefined;
    try {
      const parsed = inst.vm.callFunction(inst.jsonParse, inst.vm.undefined, argument);
      if (parsed.error !== undefined) {
        parsed.error.dispose();
        throw new Error('call failed');
      }
      recordHandle = parsed.value;
    } finally {
      argument.dispose();
    }
    if (recordHandle === undefined) throw new Error('call failed');
    let resultHandle: QuickJSHandle;
    try {
      const result = inst.vm.callFunction(inst.classify, inst.vm.undefined, recordHandle);
      if (result.error !== undefined) {
        result.error.dispose();
        throw new Error('call failed');
      }
      resultHandle = result.value;
    } finally {
      recordHandle.dispose();
    }
    try {
      if (inst.vm.typeof(resultHandle) !== 'string') return null;
      const label = inst.vm.getString(resultHandle);
      return LABEL_SET.has(label) ? (label as Label) : null;
    } finally {
      resultHandle.dispose();
    }
  };

  const classify = (record: unknown): Label => {
    if (disposed) return 'unknown';
    calls += 1;
    if (calls > limits.maxRecords) {
      errors += 1;
      return 'unknown';
    }
    const remaining = limits.totalMs - usedMs;
    if (remaining <= 0) {
      errors += 1;
      return 'unknown';
    }
    const text = serializeRecord(record);
    if (text === undefined) {
      errors += 1;
      return 'unknown';
    }
    const started = Date.now();
    interrupted = false;
    inCall = true;
    deadline = started + Math.min(limits.perRecordMs, remaining);
    let label: Label | null = null;
    let failed = false;
    try {
      label = invoke(text);
    } catch {
      failed = true;
    } finally {
      inCall = false;
      usedMs += Date.now() - started;
    }
    if (interrupted) {
      timeouts += 1;
      rebuild();
      return 'unknown';
    }
    if (failed) {
      errors += 1;
      rebuild();
      return 'unknown';
    }
    if (label === null) {
      errors += 1;
      return 'unknown';
    }
    return label;
  };

  inCall = true;
  deadline = Date.now() + limits.loadMs;
  try {
    instance = buildInstance(module, js, limits, interrupt);
  } finally {
    inCall = false;
  }

  return {
    classify,
    stats: () => ({ calls, errors, timeouts }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      const current = instance;
      instance = null;
      disposeInstance(current);
    },
  };
}
