// Masks secrets with sito (https://github.com/kamilrybacki/sito), a program that runs on this machine only.
// `sito hook` speaks the format of Claude Code hooks: JSON in, the same JSON with placeholders out, and nothing
// at all if there was no secret. It also knows the values of variables such as `*_PASSWORD` and `*_API_KEY` in its
// environment, so one of the gateway that an upstream echoes back is masked wherever it stands. `*_TOKEN` isn't one of them.

import { execFile, spawn } from 'node:child_process';
import type { SecretMasker } from '../../../../contracts/outbound/secret-masker.js';

const COMMAND = 'sito';
/** A result of 1 MiB, the most the guard accepts, takes less than 100 ms. */
const TIMEOUT_MS = 5_000;
/** A placeholder can be longer than the secret, but never by much. */
const MAX_OUTPUT_BYTES = 16 * 1_048_576;

export interface SitoOptions {
  /** Tests point this to another program. */
  readonly command?: string;
  readonly timeoutMs?: number;
}

/** The version of sito on the PATH, or null if there is none. */
export function sitoVersion(options: SitoOptions = {}): Promise<string | null> {
  return new Promise(resolve => {
    execFile(options.command ?? COMMAND, ['--version'], { timeout: options.timeoutMs ?? TIMEOUT_MS }, (error, stdout) => {
      resolve(error ? null : /^sito (\S+)/.exec(stdout)?.[1] ?? null);
    });
  });
}

/** Runs `sito hook`. Errors name what happened, never what was in the text. */
function run(input: string, options: SitoOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(options.command ?? COMMAND, ['hook'], { shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    let size = 0;
    const fail = (reason: string): void => {
      clearTimeout(timer);
      child.kill('SIGKILL');
      reject(new Error(reason));
    };
    const timer = setTimeout(() => fail('sito_timeout'), options.timeoutMs ?? TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) fail('sito_output_too_large');
      else chunks.push(chunk);
    });
    child.on('error', () => fail('sito_spawn_failed'));
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(chunks).toString('utf8'));
      else reject(new Error(`sito_exit_${code ?? 'signal'}`));
    });
    // A program that ends before it has read everything closes the pipe. `close` says why.
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

function updatedOutput(answer: string): unknown {
  try {
    return (JSON.parse(answer) as { hookSpecificOutput?: { updatedToolOutput?: unknown } }).hookSpecificOutput?.updatedToolOutput;
  } catch {
    // The message of a syntax error quotes the text.
    return undefined;
  }
}

export function createSitoMasker(options: SitoOptions = {}): SecretMasker {
  return {
    async mask(value) {
      const answer = (await run(JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'splicedock', tool_response: value }), options)).trim();
      if (answer === '') return value;
      const output = updatedOutput(answer);
      if (output === undefined) throw new Error('sito_unexpected_answer');
      return output;
    },
  };
}
