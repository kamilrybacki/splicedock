import { createHash } from 'node:crypto';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ToolContentBlock, ToolResult } from '../../../../contracts/outbound/tool-result.js';

/** `result_files` of an mcp_proxy upstream. */
export interface ResultFilesConfig {
  /** Absolute directory the gateway writes to; it must be visible to the agent. */
  dir: string;
  /** Per-file cap on decoded bytes. */
  max_bytes: number;
  /** Cap on all files written for one tool result. */
  max_total_bytes: number;
}

export const RESULT_FILE_KIND = 'splicedock.result_file';

const SHA256_HEX = /^[0-9a-f]{64}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function fail(message: string): ToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

/** Decoded size of a base64 string, computed without decoding it. */
export function base64DecodedSize(b64: string): number {
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - pad;
}

/** Upstream-chosen names are untrusted: keep a short, flat, harmless basename. */
export function safeFileName(raw: unknown): string {
  const base = typeof raw === 'string' ? (raw.split(/[\\/]/).pop() ?? '') : '';
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 80);
  return cleaned.length > 0 ? cleaned : 'artifact';
}

interface Payload {
  b64: string;
  mime?: string;
  name?: string;
  uri?: string;
  declaredSha?: string;
}

function payloadOf(block: ToolContentBlock): Payload | null {
  if (block.type === 'resource') {
    const res = block.resource as Record<string, unknown> | undefined;
    if (!res || typeof res.blob !== 'string') return null;
    const meta = (res._meta ?? {}) as Record<string, unknown>;
    return {
      b64: res.blob,
      mime: typeof res.mimeType === 'string' ? res.mimeType : undefined,
      uri: typeof res.uri === 'string' ? res.uri : undefined,
      name: typeof meta.name === 'string' ? meta.name : undefined,
      declaredSha: typeof meta.sha256 === 'string' ? meta.sha256.toLowerCase() : undefined,
    };
  }
  if ((block.type === 'image' || block.type === 'audio') && typeof block.data === 'string') {
    return { b64: block.data, mime: typeof block.mimeType === 'string' ? block.mimeType : undefined };
  }
  return null;
}

/**
 * Moves binary content (embedded resource blobs, image, audio) out of a tool
 * result into files under `cfg.dir` and returns a result that references them,
 * so large artifacts never enter model context. Size is checked before decoding.
 * When the upstream declares a sha256 for a blob, it must match the received
 * bytes, otherwise the whole result is an error and nothing is kept.
 * Files are named `<sha256>-<name>`, written 0600 via temp file + rename.
 */
export async function spillResultFiles(result: ToolResult, cfg: ResultFilesConfig): Promise<ToolResult> {
  const blocks = result.content;
  if (result.isError || !Array.isArray(blocks)) return result;
  if (!blocks.some(b => payloadOf(b) !== null)) return result;

  let total = 0;
  const spilled: string[] = [];
  const written: string[] = [];
  const content: ToolContentBlock[] = [];
  try {
    await mkdir(cfg.dir, { recursive: true, mode: 0o700 });
    for (const block of blocks) {
      const p = payloadOf(block);
      if (!p) { content.push(block); continue; }
      if (!BASE64.test(p.b64) || p.b64.length % 4 !== 0) throw new Error('result_files: blob is not valid base64');
      const size = base64DecodedSize(p.b64);
      if (size > cfg.max_bytes) throw new Error(`result_files: blob of ${size} bytes exceeds max_bytes ${cfg.max_bytes}`);
      total += size;
      if (total > cfg.max_total_bytes) throw new Error(`result_files: result exceeds max_total_bytes ${cfg.max_total_bytes}`);
      spilled.push(p.b64);
      const bytes = Buffer.from(p.b64, 'base64');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      if (p.declaredSha !== undefined) {
        if (!SHA256_HEX.test(p.declaredSha) || p.declaredSha !== sha256) {
          throw new Error(`result_files: sha256 mismatch (declared ${p.declaredSha}, received ${sha256})`);
        }
      }
      const name = safeFileName(p.name ?? p.uri);
      const path = join(cfg.dir, `${sha256}-${name}`);
      const tmp = `${path}.${process.pid}.tmp`;
      await writeFile(tmp, bytes, { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, path);
      written.push(path);
      const ref = { kind: RESULT_FILE_KIND, path, size_bytes: bytes.length, sha256, sha256_verified: p.declaredSha !== undefined, mime_type: p.mime ?? null, name };
      content.push({ type: 'text', text: JSON.stringify(ref) });
    }
  } catch (err) {
    await Promise.all(written.map(f => rm(f, { force: true })));
    return fail(err instanceof Error ? err.message : 'result_files: could not store result');
  }
  // Typed upstream returns (e.g. FastMCP `-> EmbeddedResource`) mirror the
  // content into structuredContent; leaving that copy would re-inline the blob.
  const { structuredContent, ...rest } = result;
  const serialized = structuredContent === undefined ? '' : JSON.stringify(structuredContent);
  const keepStructured = structuredContent !== undefined && !spilled.some(b64 => serialized.includes(b64));
  return keepStructured ? { ...rest, content, structuredContent } : { ...rest, content };
}

/** Best-effort removal of the files a spilled result references (used when a result is withdrawn after the spill). */
export async function removeSpilledFiles(result: ToolResult): Promise<void> {
  if (!Array.isArray(result.content)) return;
  for (const block of result.content) {
    if (block.type !== 'text' || typeof block.text !== 'string') continue;
    try {
      const ref = JSON.parse(block.text) as { kind?: unknown; path?: unknown };
      if (ref.kind === RESULT_FILE_KIND && typeof ref.path === 'string') await rm(ref.path, { force: true });
    } catch { /* not a reference */ }
  }
}
