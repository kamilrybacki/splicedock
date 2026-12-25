import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';

/** What a failed `tools/call` says about the call itself.
 *  - `not_run`: the upstream did not take it, so it can be sent again.
 *  - `answered`: the upstream replied with an error, or with a result that breaks the tool's output schema.
 *  - `unknown`: it was sent and no usable reply came back. It may have taken effect. */
export type CallFailure = 'not_run' | 'answered' | 'unknown';

/** Connections that were never opened. */
const NO_CONNECTION = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);
/** Envoy also answers 503 when the connection broke after it had passed the request on. */
const PASSED_ON = /reset reason: (?!.*(connection failure|connection timeout|overflow))/i;

/** Classifies the error of a call whose request left the gateway. */
export function callFailure(error: unknown): CallFailure {
  if (!(error instanceof Error)) return 'unknown';
  if (error instanceof McpError) return timedOut(error) || closed(error) ? 'unknown' : 'answered';
  const status = httpStatus(error);
  // 3xx and 4xx refuse a request, 503 does not take it. After any other status it may have run.
  if (status !== undefined) return status < 500 || (status === 503 && !PASSED_ON.test(error.message)) ? 'not_run' : 'unknown';
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && NO_CONNECTION.has(code) ? 'not_run' : 'unknown';
}

/** An answer that asks for a new session. The specified way is HTTP 404, but some servers answer the call. */
export function asksForNewSession(error: unknown): boolean {
  return error instanceof McpError &&
    /session.{0,12}?(not[ _-]?found|expired|terminated|closed)|(no valid|invalid|expired|unknown|missing) session|not initialized/i.test(error.message);
}

/** Why there is no result, without addresses or upstream text. */
export function failureReason(error: unknown): string {
  if (error instanceof McpError && timedOut(error)) return 'it did not answer in time';
  const status = error instanceof Error ? httpStatus(error) : undefined;
  return status === undefined ? 'the connection was lost or the answer was not readable' : `it answered HTTP ${status}`;
}

// The client raises these itself. An upstream can use the same codes for its answers, so the text decides too.
function timedOut(error: McpError): boolean {
  return error.code === ErrorCode.RequestTimeout &&
    /(Request timed out|Maximum total timeout exceeded|: (TimeoutError|AbortError): [^:]*)$/.test(error.message);
}
function closed(error: McpError): boolean {
  return error.code === ErrorCode.ConnectionClosed && /(Connection closed|Request was cancelled)$/.test(error.message);
}

/** HTTP status of a POST that was not accepted. The SSE client has it in the message only. */
function httpStatus(error: Error): number | undefined {
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'number' && code >= 300) return code;
  const match = /\(HTTP (\d{3})\)/.exec(error.message);
  return match ? Number(match[1]) : undefined;
}
