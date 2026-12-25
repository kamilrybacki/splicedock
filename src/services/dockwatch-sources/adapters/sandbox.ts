// QuickJS sandbox for a custom source's `classify(record)` (ADR 0018, "Processors:
// sandboxed TypeScript"). The engine and the limits pattern mirror Code Mode's executor
// without importing it (Code Mode is a separate service). The classifier is untrusted code
// and the record is untrusted data, so nothing here logs or echoes either; only fixed text,
// counts and validated labels leave this module.

import {
  newQuickJSWASMModule,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSWASMModule,
} from 'quickjs-emscripten';
import { SANDBOX_LIMITS } from '../sandbox-catalog.js';
import { SANDBOX_PRELUDE } from '../sandbox-prelude.js';
import { LABELS, MAX_INDICATORS_PER_ROW, type Label } from '../source-rules.js';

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

import {
  SandboxBrokenError,
  type ProcessedDropReason,
  type ProcessedExplanation,
  type ProcessedIndicator,
  type ProcessInspection,
} from '../processor-results.js';
export type {
  ProcessedDropReason,
  ProcessedExplanation,
  ProcessedIndicator,
  ProcessInspection,
  ProcessOutcome,
} from '../processor-results.js';

// Every sandbox loads a module of its own, which takes a few milliseconds. In a shared one, a
// script that breaks the module would change the results of every other source until a restart.
// The methods throw `SandboxBrokenError` once their module failed, and never anything else.
export interface ProcessorSandbox {
  process(row: unknown): readonly ProcessedIndicator[];
  /** Same as `process`, plus why output was dropped (for the admin dry run). */
  inspect(row: unknown): ProcessInspection;
  stats(): ClassifierStats;
  dispose(): void;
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

// The values live in sandbox-catalog.ts so the wizard's help panel shows the real limits.
const DEFAULTS = {
  memoryBytes: SANDBOX_LIMITS.memoryBytes,
  stackBytes: SANDBOX_LIMITS.stackBytes,
  perRecordMs: SANDBOX_LIMITS.perRecordMs,
  totalMs: SANDBOX_LIMITS.totalMs,
  // Loading runs the source's top-level code once; it is not a per-record budget, and a
  // CPU-starved host must not turn a valid load into a failure.
  loadMs: SANDBOX_LIMITS.loadMs,
  maxRecords: SANDBOX_LIMITS.maxRecords,
} as const;

const MAX_RECORD_BYTES = SANDBOX_LIMITS.maxRecordBytes;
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

/** The module itself failed, not the script in it. Nothing in it may be used or disposed after that. */
function moduleBroke(error: unknown): boolean {
  return error instanceof RangeError || error instanceof WebAssembly.RuntimeError;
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

// Adds the sandbox library (sandbox-prelude.ts) before the untrusted code runs. It is
// evaluated under the same interrupt handler and memory limit as the code itself.
function loadPrelude(vm: QuickJSContext): void {
  const result = vm.evalCode(SANDBOX_PRELUDE);
  if (result.error !== undefined) {
    result.error.dispose();
    throw new Error('sandbox prelude failed to load');
  }
  result.value.dispose();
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
    loadPrelude(vm);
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
    if (!moduleBroke(error)) {
      vm?.dispose();
      runtime.dispose();
    }
    throw error;
  }
}

export async function createClassifierSandbox(
  js: string,
  overrides: SandboxLimits = {},
): Promise<ClassifierSandbox> {
  const limits = resolveLimits(overrides);
  const module = await newQuickJSWASMModule();
  let instance: Instance | null = null;
  let disposed = false;
  let calls = 0;
  let errors = 0;
  let timeouts = 0;
  let usedMs = 0;
  let deadline = Number.POSITIVE_INFINITY;
  let interrupted = false;
  let inCall = false;
  let broken = false;

  const interrupt = (): boolean => {
    if (!inCall) return false;
    if (Date.now() >= deadline) {
      interrupted = true;
      return true;
    }
    return false;
  };

  const giveUp = (): never => {
    broken = true;
    instance = null;
    throw new SandboxBrokenError();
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
    } catch (error) {
      if (moduleBroke(error)) giveUp();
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
    if (broken) throw new SandboxBrokenError();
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
    } catch (error) {
      if (moduleBroke(error)) giveUp();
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

interface ProcessorInstance {
  readonly runtime: QuickJSRuntime;
  readonly vm: QuickJSContext;
  readonly processFn: QuickJSHandle;
  readonly jsonParse: QuickJSHandle;
  readonly jsonStringify: QuickJSHandle;
}

const MAX_PROCESSOR_RESULT_BYTES = SANDBOX_LIMITS.maxResultBytes;

function disposeProcessorInstance(inst: ProcessorInstance | null): void {
  if (inst === null) return;
  try { inst.processFn.dispose(); } catch { /* ignore */ }
  try { inst.jsonParse.dispose(); } catch { /* ignore */ }
  try { inst.jsonStringify.dispose(); } catch { /* ignore */ }
  try { inst.vm.dispose(); } catch { /* ignore */ }
  try { inst.runtime.dispose(); } catch { /* ignore */ }
}

function buildProcessorInstance(
  module: QuickJSWASMModule,
  js: string,
  limits: ResolvedLimits,
  interrupt: () => boolean,
): ProcessorInstance {
  const runtime = module.newRuntime();
  runtime.setMemoryLimit(limits.memoryBytes);
  runtime.setMaxStackSize(limits.stackBytes);
  runtime.setInterruptHandler(interrupt);
  let vm: QuickJSContext | undefined;
  try {
    vm = runtime.newContext();
    loadPrelude(vm);
    const globalJson = vm.getProp(vm.global, 'JSON');
    const jsonParse = vm.getProp(globalJson, 'parse');
    const jsonStringify = vm.getProp(globalJson, 'stringify');
    globalJson.dispose();
    const evaluated = vm.evalCode(js);
    if (evaluated.error !== undefined) {
      evaluated.error.dispose();
      jsonParse.dispose();
      jsonStringify.dispose();
      throw new Error('processor failed to load');
    }
    evaluated.value.dispose();
    const processFn = vm.getProp(vm.global, 'process');
    if (vm.typeof(processFn) !== 'function') {
      processFn.dispose();
      jsonParse.dispose();
      jsonStringify.dispose();
      throw new Error('process function missing');
    }
    return { runtime, vm, processFn, jsonParse, jsonStringify };
  } catch (error) {
    if (!moduleBroke(error)) {
      vm?.dispose();
      runtime.dispose();
    }
    throw error;
  }
}

const EMPTY_EXPLANATION: ProcessedExplanation = { indicators: [], drops: [], coerced: 0 };

/** Validates a `process(row)` JSON result; every discarded item is reported with a fixed reason. */
export function explainProcessedOutput(jsonText: string): ProcessedExplanation {
  if (Buffer.byteLength(jsonText, 'utf8') > MAX_PROCESSOR_RESULT_BYTES) {
    return { ...EMPTY_EXPLANATION, drops: ['result_too_large'] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    return { ...EMPTY_EXPLANATION, drops: ['not_json'] };
  }
  if (raw === null || raw === undefined) return EMPTY_EXPLANATION;
  if (!Array.isArray(raw) && typeof raw !== 'object') {
    return { ...EMPTY_EXPLANATION, drops: ['not_object'] };
  }
  const items: readonly unknown[] = Array.isArray(raw) ? raw : [raw];
  const out: ProcessedIndicator[] = [];
  const drops: ProcessedDropReason[] = [];
  let coerced = 0;
  for (const item of items) {
    if (out.length >= MAX_INDICATORS_PER_ROW) {
      drops.push('cap_256');
      break;
    }
    if (item === null || typeof item !== 'object') {
      drops.push('not_object');
      continue;
    }
    const obj = item as Record<string, unknown>;
    const kind = obj['kind'];
    const value = obj['value'];
    const label = obj['label'];
    if (kind !== 'host' && kind !== 'package') {
      drops.push('bad_kind');
      continue;
    }
    if (typeof value !== 'string') {
      drops.push('value_not_string');
      continue;
    }
    const valid = typeof label === 'string' && LABEL_SET.has(label);
    if (!valid) coerced += 1;
    out.push({ kind, value, label: valid ? (label as Label) : 'unknown' });
  }
  return { indicators: out, drops, coerced };
}

export async function createProcessorSandbox(
  js: string,
  overrides: SandboxLimits = {},
): Promise<ProcessorSandbox> {
  const limits = resolveLimits(overrides);
  const module = await newQuickJSWASMModule();
  let instance: ProcessorInstance | null = null;
  let disposed = false;
  let calls = 0;
  let errors = 0;
  let timeouts = 0;
  let usedMs = 0;
  let deadline = Number.POSITIVE_INFINITY;
  let interrupted = false;
  let inCall = false;
  let broken = false;

  const interrupt = (): boolean => {
    if (!inCall) return false;
    if (Date.now() >= deadline) {
      interrupted = true;
      return true;
    }
    return false;
  };

  const giveUp = (): never => {
    broken = true;
    instance = null;
    throw new SandboxBrokenError();
  };

  const rebuild = (): void => {
    disposeProcessorInstance(instance);
    instance = null;
    const started = Date.now();
    inCall = true;
    deadline = started + Math.min(limits.loadMs, Math.max(0, limits.totalMs - usedMs));
    try {
      instance = buildProcessorInstance(module, js, limits, interrupt);
    } catch (error) {
      if (moduleBroke(error)) giveUp();
    } finally {
      inCall = false;
      usedMs += Date.now() - started;
    }
  };

  const invoke = (text: string): ProcessedExplanation => {
    const inst = instance;
    if (inst === null) throw new Error('no instance');
    const argument = inst.vm.newString(text);
    let rowHandle: QuickJSHandle | undefined;
    try {
      const parsed = inst.vm.callFunction(inst.jsonParse, inst.vm.undefined, argument);
      if (parsed.error !== undefined) {
        parsed.error.dispose();
        throw new Error('call failed');
      }
      rowHandle = parsed.value;
    } finally {
      argument.dispose();
    }
    if (rowHandle === undefined) throw new Error('call failed');
    let resultHandle: QuickJSHandle;
    try {
      const result = inst.vm.callFunction(inst.processFn, inst.vm.undefined, rowHandle);
      if (result.error !== undefined) {
        result.error.dispose();
        throw new Error('call failed');
      }
      resultHandle = result.value;
    } finally {
      rowHandle.dispose();
    }
    let strHandle: QuickJSHandle;
    try {
      const stringified = inst.vm.callFunction(inst.jsonStringify, inst.vm.undefined, resultHandle);
      if (stringified.error !== undefined) {
        stringified.error.dispose();
        throw new Error('call failed');
      }
      strHandle = stringified.value;
    } finally {
      resultHandle.dispose();
    }
    try {
      // `undefined` (and functions) stringify to undefined: nothing emitted, not an error.
      if (inst.vm.typeof(strHandle) !== 'string') return EMPTY_EXPLANATION;
      return explainProcessedOutput(inst.vm.getString(strHandle));
    } finally {
      strHandle.dispose();
    }
  };

  const limited = (): ProcessInspection => ({ ...EMPTY_EXPLANATION, outcome: 'limit' });

  const inspect = (row: unknown): ProcessInspection => {
    if (broken) throw new SandboxBrokenError();
    if (disposed) return limited();
    calls += 1;
    if (calls > limits.maxRecords) {
      errors += 1;
      return limited();
    }
    const remaining = limits.totalMs - usedMs;
    if (remaining <= 0) {
      errors += 1;
      return limited();
    }
    const text = serializeRecord(row);
    if (text === undefined) {
      errors += 1;
      return limited();
    }
    const started = Date.now();
    interrupted = false;
    inCall = true;
    deadline = started + Math.min(limits.perRecordMs, remaining);
    let result: ProcessedExplanation = EMPTY_EXPLANATION;
    let failed = false;
    try {
      result = invoke(text);
    } catch (error) {
      if (moduleBroke(error)) giveUp();
      failed = true;
    } finally {
      inCall = false;
      usedMs += Date.now() - started;
    }
    if (interrupted) {
      timeouts += 1;
      rebuild();
      return { ...EMPTY_EXPLANATION, outcome: 'timeout' };
    }
    if (failed) {
      errors += 1;
      rebuild();
      return { ...EMPTY_EXPLANATION, outcome: 'threw' };
    }
    return { ...result, outcome: 'ok' };
  };

  const process = (row: unknown): readonly ProcessedIndicator[] => inspect(row).indicators;

  inCall = true;
  deadline = Date.now() + limits.loadMs;
  try {
    instance = buildProcessorInstance(module, js, limits, interrupt);
  } finally {
    inCall = false;
  }

  return {
    process,
    inspect,
    stats: () => ({ calls, errors, timeouts }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      const current = instance;
      instance = null;
      disposeProcessorInstance(current);
    },
  };
}
