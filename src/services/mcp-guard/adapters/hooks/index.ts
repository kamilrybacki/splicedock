// Functions written in Rust, from the folder `hooks`: sito, which masks secrets, and a small neural network that knows orders
// to a model from descriptions. They are compiled to WebAssembly and run in a thread of their own. So a long text doesn't keep
// the gateway from answering, one that takes too long can be stopped, and neither can reach anything on this machine.

import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { OrderReader } from '../../../../contracts/outbound/order-reader.js';
import type { SecretMasker } from '../../../../contracts/outbound/secret-masker.js';

/** The same place seen from `src` and from `dist`. */
const FOLDER = new URL('../../../../../hooks/', import.meta.url);
/** A result of 1 MiB, the most the guard accepts, takes about 75 ms. */
const TIMEOUT_MS = 5_000;

export interface HooksOptions {
  /** Tests point these to something else. */
  readonly worker?: URL;
  readonly module?: URL;
  readonly timeoutMs?: number;
  /** Names and beginnings that always stand for a secret, one per line: https://kamilrybacki.github.io/sito/always.html */
  readonly names?: string;
  /** Values of variables that are called like a secret are masked wherever they stand. */
  readonly variables?: Readonly<Record<string, string | undefined>>;
}

export interface Hooks extends SecretMasker, OrderReader {
  /** Returns what is wrong with the list of names, or an empty text. Rejects if the functions can't be used on this machine. */
  check(): Promise<string>;
  close(): void;
}

interface Call {
  readonly resolve: (answers: readonly string[]) => void;
  readonly reject: (reason: Error) => void;
  readonly timer: NodeJS.Timeout;
}

type Answer = { readonly id: number; readonly answers: readonly string[] } | { readonly id: number; readonly error: string };

export function createHooks(options: HooksOptions = {}): Hooks {
  const open = new Map<number, Call>();
  let worker: Worker | undefined;
  let last = 0;
  const names = options.names ?? '';

  /** Ends the thread. The next call starts a new one. Errors name what happened, never what was in a text. */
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
    const variables = Object.entries(options.variables ?? process.env).map(([name, value]) => `${name}=${value ?? ''}\0`).join('');
    const started = new Worker(options.worker ?? new URL('worker.mjs', FOLDER), {
      workerData: { file: fileURLToPath(options.module ?? new URL('hooks.wasm', FOLDER)), names, variables },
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

  function run(name: 'list' | 'mask' | 'orders', texts: readonly string[]): Promise<readonly string[]> {
    return new Promise((resolve, reject) => {
      worker ??= start();
      const id = ++last;
      open.set(id, { resolve, reject, timer: setTimeout(() => stop('hooks_timeout'), options.timeoutMs ?? TIMEOUT_MS) });
      worker.postMessage({ id, name, texts });
    });
  }

  return {
    async check() { return (await run('list', [names]))[0] ?? ''; },
    async mask(value) {
      const before = JSON.stringify(value);
      const [after] = await run('mask', [before]);
      if (after === before) return value;
      // The message of a syntax error quotes the text.
      try { return JSON.parse(after ?? '') as unknown; } catch { throw new Error('hooks_unexpected_answer'); }
    },
    async read(texts) {
      return (await run('orders', texts)).map(answer => {
        const [chance, marked, passage] = answer.split('\n');
        return passage === undefined ? null : { passage, chance: Number(chance), marked: marked === 'marked' };
      });
    },
    close() { stop('hooks_closed'); },
  };
}
