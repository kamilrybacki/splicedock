// A thread that runs functions of `hooks.wasm`. It starts with the first call. One that takes too long is stopped, and the next call
// gets a new one.

import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

/** The same place seen from `src` and from `dist`. */
const FOLDER = new URL('../../../../../hooks/', import.meta.url);

export interface ThreadOptions {
  /** Tests point these to something else. */
  readonly worker?: URL;
  readonly module?: URL;
  readonly timeoutMs: number;
  /** What the thread knows from the start. */
  readonly data: () => Readonly<Record<string, string>>;
}

export interface Thread {
  /** After `until`, texts that are left get an empty answer. */
  run(name: string, texts: readonly string[], until?: number): Promise<readonly string[]>;
  /** Ends the thread. Open calls are rejected with the reason. */
  stop(reason: string): void;
  /** Ends the thread unless somebody waits for an answer. */
  rest(): void;
}

interface Call {
  readonly resolve: (answers: readonly string[]) => void;
  readonly reject: (reason: Error) => void;
  readonly timer: NodeJS.Timeout;
}

type Answer = { readonly id: number; readonly answers: readonly string[] } | { readonly id: number; readonly error: string };

export const inFolder = (file: string): string => fileURLToPath(new URL(file, FOLDER));

export function createThread(options: ThreadOptions): Thread {
  const open = new Map<number, Call>();
  let worker: Worker | undefined;
  let last = 0;

  /** The next call starts a new thread. Errors name what happened, never what was in a text. */
  function stop(reason: string): void {
    void worker?.terminate();
    worker = undefined;
    for (const call of open.values()) {
      clearTimeout(call.timer);
      call.reject(new Error(reason));
    }
    open.clear();
  }

  function start(): Worker {
    const started = new Worker(options.worker ?? new URL('worker.mjs', FOLDER), {
      workerData: { file: options.module === undefined ? inFolder('hooks.wasm') : fileURLToPath(options.module), ...options.data() },
      env: {}, execArgv: [],
    });
    // It must not keep the gateway from ending. The timer of a call does that until there is an answer.
    started.unref();
    const lost = (reason: string) => () => { if (worker === started) stop(reason); };
    started.on('error', lost('hooks_crashed'));
    started.on('exit', lost('hooks_ended'));
    started.on('message', (answer: Answer) => {
      const call = open.get(answer.id);
      if (call === undefined) return;
      open.delete(answer.id);
      clearTimeout(call.timer);
      if ('error' in answer) call.reject(new Error(answer.error));
      else call.resolve(answer.answers);
    });
    return started;
  }

  return {
    run: (name, texts, until) => new Promise((resolve, reject) => {
      worker ??= start();
      const id = ++last;
      open.set(id, { resolve, reject, timer: setTimeout(() => stop('hooks_timeout'), options.timeoutMs) });
      worker.postMessage({ id, name, texts, ...(until === undefined ? {} : { until }) });
    }),
    stop,
    rest() { if (open.size === 0) stop('hooks_resting'); },
  };
}
