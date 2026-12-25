/** `fetch` gives up when the headers, or the next part of the body, take five minutes. */
const FETCH_LIMIT_MS = 300_000;

type Dispatch = (options: Record<string, unknown>, handler: unknown) => boolean;
interface Pool { compose(wrap: (dispatch: Dispatch) => Dispatch): Pool }

/** Options for a `fetch` whose signal allows more time than that: only the signal counts then. */
export function patientFetch(timeoutMs: number): RequestInit {
  if (timeoutMs < FETCH_LIMIT_MS) return {};
  void globalThis.Headers; // Node creates its connection pool when something of `fetch` is used first.
  const pool = (globalThis as Record<symbol, unknown>)[Symbol.for('undici.globalDispatcher.1')] as Partial<Pool> | undefined;
  const dispatcher = pool?.compose?.(dispatch => (options, handler) => dispatch({ ...options, headersTimeout: 0, bodyTimeout: 0 }, handler));
  return dispatcher === undefined ? {} : { dispatcher } as RequestInit;
}
