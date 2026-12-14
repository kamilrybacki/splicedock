import { canonicalize } from './canonical.js';
import { sha256Hex } from './digest.js';
import type { TraceEntry, ReplayPhase } from '../code-mode/preflight.js';
import type { Projection } from '../../contracts/outbound/replay-projection.js';

export type { Projection };

const stripQuery = (url: string): string => {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return 'invalid-url';
  }
};

const digestOf = (value: unknown): string => sha256Hex(canonicalize(value));

const parseBody = (body: string | undefined): unknown => {
  if (body === undefined) return null;
  try { return JSON.parse(body); } catch { return body; }
};

/** A replay-safe view of one observed operation: never carries raw arguments, bodies or query strings. */
export function projectEntry(entry: TraceEntry, phase: ReplayPhase, seq: number): Projection {
  const bytes = Buffer.byteLength(JSON.stringify(entry));
  if ('driver' in entry) {
    if (entry.driver === 'mcp_proxy') {
      return { tool: entry.tool, phase, seq, kind: 'operation', method: entry.method,
        target: stripQuery(entry.url), bodyDigest: digestOf(entry.params), bytes };
    }
    return { tool: entry.tool, phase, seq, kind: 'operation', method: entry.driver,
      target: entry.command, bodyDigest: digestOf(entry.argv), bytes };
  }
  return { tool: entry.tool, phase, seq, kind: 'http', method: entry.method,
    target: stripQuery(entry.url), bodyDigest: digestOf(parseBody(entry.body)), bytes };
}
