const REDIRECTS = [301, 302, 303, 307, 308];
const MAX_REDIRECTS = 20;

interface Init { method: string; headers: Record<string, string>; body: string | undefined; signal: AbortSignal }

/** The same server, or its own upgrade from http to https. */
function keepsKey(from: URL, to: URL): boolean {
  return to.origin === from.origin
    || (from.protocol === 'http:' && to.protocol === 'https:' && to.hostname === from.hostname && from.port === '' && to.port === '');
}

/**
 * `fetch` for a request with a key in a header of any name. A redirect to another server loses the
 * key: `fetch` itself takes only `Authorization` out. Methods and bodies change as `fetch` changes them.
 */
export async function fetchWithKey(url: string, init: Init, keyHeader: string): Promise<Response> {
  let { method, body, headers } = init;
  let from = new URL(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetch(from.href, { method, headers, body, signal: init.signal, redirect: 'manual' });
    const location = REDIRECTS.includes(response.status) ? response.headers.get('location') : null;
    if (location === null) return response;
    await response.body?.cancel();
    const to = new URL(location, from);
    if (!keepsKey(from, to)) headers = Object.fromEntries(Object.entries(headers).filter(([name]) => name !== keyHeader));
    if (response.status === 303 || (response.status < 303 && method === 'POST')) {
      method = 'GET';
      body = undefined;
    }
    from = to;
  }
  throw new Error(`The API redirected more than ${MAX_REDIRECTS} times`);
}
