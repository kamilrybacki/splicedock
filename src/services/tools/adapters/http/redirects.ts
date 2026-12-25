import { networkFailure, neverConnected, RedirectError } from '../../../../common/http/failure.js';

const REDIRECTS = [301, 302, 303, 307, 308];
const MAX_REDIRECTS = 20;
/** Headers that `fetch` does not send to another server either. */
const FOR_ONE_SERVER = ['authorization', 'proxy-authorization', 'cookie', 'host'];

type Init = Omit<RequestInit, 'method' | 'headers' | 'redirect'> & { method: string; headers: Record<string, string> };

/** The same server, or its own upgrade from http to https. */
function keepsKey(from: URL, to: URL): boolean {
  return to.origin === from.origin
    || (from.protocol === 'http:' && to.protocol === 'https:' && to.hostname === from.hostname && from.port === '' && to.port === '');
}

/** Letters outside ASCII come as the bytes of UTF-8, which the header shows one by one. `fetch` reads them like this as well. */
const readable = (location: string): string => Buffer.from(location, 'latin1').toString('utf8');

const without = (headers: Record<string, string>, names: readonly string[]): Record<string, string> =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !names.includes(name.toLowerCase())));

/**
 * `fetch`, with two differences. A key in the header `keyHeader` stays with its server like `Authorization`
 * does. And a failure after a redirect is a `RedirectError`, because a server has had the request then.
 * Methods, bodies, headers and the kinds of address are those of `fetch`.
 */
export async function fetchFollowing(url: string, init: Init, keyHeader?: string): Promise<Response> {
  let { method, body, headers } = init;
  let from = new URL(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetch(from.href, { ...init, method, headers, body, redirect: 'manual' })
      .catch((error: unknown) => { throw hop === 0 ? error : afterRedirect(error); });
    const location = REDIRECTS.includes(response.status) ? response.headers.get('location') : null;
    if (location === null) return response;
    await response.body?.cancel();
    const to = URL.canParse(readable(location), from) ? new URL(readable(location), from) : undefined;
    if (to?.protocol !== 'http:' && to?.protocol !== 'https:') throw new RedirectError('it redirected to an invalid address');
    if (!keepsKey(from, to)) headers = without(headers, [...FOR_ONE_SERVER, ...(keyHeader ? [keyHeader.toLowerCase()] : [])]);
    if ((response.status === 303 && method !== 'GET') || (response.status < 303 && method === 'POST')) {
      method = 'GET';
      body = undefined;
      headers = without(headers, ['content-type']);
    }
    from = to;
  }
  throw new RedirectError(`it redirected more than ${MAX_REDIRECTS} times`);
}

/** Failures of `fetch` are of the type `TypeError`. A timeout says enough by itself. */
function afterRedirect(error: unknown): unknown {
  if (!(error instanceof TypeError)) return error;
  const reason = networkFailure(error);
  if (reason === undefined) return new RedirectError('it redirected to an invalid address'); // the text of the error names it
  return new RedirectError(neverConnected(error) ? `it redirected to an address that cannot be reached (${reason})` : `it redirected, and ${reason}`, { cause: error });
}
