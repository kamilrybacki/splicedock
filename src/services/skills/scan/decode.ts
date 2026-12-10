// Base64 blobs hide payloads from line rules. Decode one level and let the
// caller re-scan the text; binary results (images, archives) are dropped.

import { decodeText } from './text.js';

const BLOB = /[A-Za-z0-9+/]{256,}={0,2}/g;

/** Decoded UTF-8 text of each base64 blob on the line (depth 1 only). */
export function decodeBlobs(line: string): string[] {
  const out: string[] = [];
  for (const match of line.matchAll(BLOB)) {
    const raw = match[0];
    const unpadded = raw.replace(/=+$/, '');
    if (unpadded.length % 4 === 1) continue;
    const text = decodeText(new Uint8Array(Buffer.from(unpadded, 'base64')));
    if (text !== undefined && text.length > 0) out.push(text);
  }
  return out;
}
