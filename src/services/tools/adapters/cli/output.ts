import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;

export interface CliOutput {
  text: string;
  /** The rest was dropped, so the text may end inside a word. */
  truncated: boolean;
}

/** Collects what a command prints, up to 10 MiB. The decoder joins characters that are split between two chunks. */
export function collectOutput(stream: Readable | null): () => CliOutput {
  const decoder = new StringDecoder('utf8');
  let text = '';
  let bytes = 0;
  stream?.on('data', (chunk: Buffer) => {
    bytes += chunk.byteLength;
    if (bytes <= MAX_OUTPUT_BYTES) text += decoder.write(chunk);
  });
  return () => (bytes > MAX_OUTPUT_BYTES ? { text, truncated: true } : { text: text + decoder.end(), truncated: false });
}

/** Tells the agent that something is missing at the end. */
export const CUT_NOTE = '\n[Cut here: the command printed more than 10 MiB.]';
