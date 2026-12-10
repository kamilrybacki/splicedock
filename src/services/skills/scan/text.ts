// Shared text helpers for the scanner and the semantic payload builder.

/** Strip control, bidi and zero-width characters and bound the evidence length. */
export function excerpt(line: string): string {
  // Control characters are intentionally removed from displayed evidence.
  // eslint-disable-next-line no-control-regex
  return line.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]/gu, '').slice(0, 120);
}

/** True when decoded text looks like binary rather than text. */
export function looksBinary(content: string): boolean {
  if (content.includes('\0')) return true;
  let controls = 0;
  for (const char of content) {
    const code = char.codePointAt(0) ?? 0;
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127) controls += 1;
  }
  return controls > 0 && controls / content.length > 0.1;
}

/** Decode bytes as UTF-8 text, or return undefined when they are not text. */
export function decodeText(bytes: Uint8Array): string | undefined {
  try {
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return looksBinary(content) ? undefined : content;
  } catch {
    return undefined;
  }
}

/** Split on the same line breaks everywhere so line numbers agree. */
export function splitLines(content: string): string[] {
  return content.split(/\r\n|\n|\r/);
}
