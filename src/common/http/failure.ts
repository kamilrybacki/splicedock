/** Connections that were never opened. */
const NO_CONNECTION = /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT|ERR_SSL_WRONG_VERSION_NUMBER)$/;
/** The server's certificate was refused, for example `CERT_HAS_EXPIRED` or `DEPTH_ZERO_SELF_SIGNED_CERT`. */
const BAD_CERTIFICATE = /CERT|^UNABLE_TO_/;
/** Addresses that `fetch` does not open. A URL without `http://` has the scheme `localhost:`. */
const NOT_OPENED = /^(bad port|unknown scheme)$/;

interface Cause { code?: unknown; message?: unknown }
const causeOf = (error: unknown): Cause => ((error instanceof Error ? error.cause : undefined) ?? {}) as Cause;

/** No answer after a redirect. The server that sent the redirect has had the request. */
export class RedirectError extends Error { override readonly name = 'RedirectError'; }

/** True when a failed `fetch` never had a connection, so the server did not get the request. */
export function neverConnected(error: unknown): boolean {
  if (error instanceof RedirectError) return false;
  const { code, message } = causeOf(error);
  return typeof code === 'string' ? NO_CONNECTION.test(code) || BAD_CERTIFICATE.test(code) : NOT_OPENED.test(String(message));
}

/** Why `fetch` has no answer, without addresses. Its own text is only "fetch failed" or "terminated". Undefined for other errors. */
export function networkFailure(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  if (error instanceof RedirectError) return error.message;
  if (error.name === 'TimeoutError') return 'it did not answer in time';
  if (error.message !== 'fetch failed' && error.message !== 'terminated') return undefined;
  const { code, message } = causeOf(error);
  if (message === 'unexpected redirect') return 'it answered with a redirect, which is not followed here';
  if (neverConnected(error)) return typeof code === 'string' ? code : String(message);
  return `the connection was lost${typeof code === 'string' ? ` (${code})` : ''}`;
}
