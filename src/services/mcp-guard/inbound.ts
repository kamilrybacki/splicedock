export type InboundVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'result-too-large' | 'unsupported-content' };

export interface InboundLimits {
  readonly maxBytes: number;
}

const SUPPORTED = new Set(['text', 'image', 'audio', 'resource', 'resource_link']);

/** Pure shape and budget check of an upstream tool result, run before anything is returned or spilled. */
export function inspectResult(result: unknown, limits: InboundLimits): InboundVerdict {
  if (result === null || typeof result !== 'object') return { ok: false, reason: 'unsupported-content' };
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return { ok: false, reason: 'unsupported-content' };
  let bytes = 0;
  for (const part of content) {
    const type = part !== null && typeof part === 'object' ? (part as { type?: unknown }).type : undefined;
    if (typeof type !== 'string' || !SUPPORTED.has(type)) return { ok: false, reason: 'unsupported-content' };
    bytes += Buffer.byteLength(JSON.stringify(part), 'utf8');
    if (bytes > limits.maxBytes) return { ok: false, reason: 'result-too-large' };
  }
  const structured = (result as { structuredContent?: unknown }).structuredContent;
  if (structured !== undefined) {
    bytes += Buffer.byteLength(JSON.stringify(structured) ?? '', 'utf8');
    if (bytes > limits.maxBytes) return { ok: false, reason: 'result-too-large' };
  }
  return { ok: true };
}
