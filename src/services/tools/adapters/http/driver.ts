import { resolveAuthValue } from '../../../secrets/adapters/vault/resolver.js';
import type { CredentialBroker } from '../../../secrets/base.js';
import { resolveCredentialSource } from '../../../secrets/adapters/resolution.js';
import { currentCaller } from '../../../../common/request/context.js';
import type { HttpToolConfig } from '../../../../config/types.js';
import { retry } from '../../../../common/retry.js';
import type { McpCallResult } from '../../../../contracts/internal/mcp/result.js';
export type { McpCallResult } from '../../../../contracts/internal/mcp/result.js';

import type { HttpExchange, HttpRequest } from '../../../../contracts/outbound/http/exchange.js';
export type { HttpExchange, HttpRequest } from '../../../../contracts/outbound/http/exchange.js';
import type { OnSend } from '../../../../contracts/outbound/on-send.js';
import { namesTarget, paramError } from '../../params.js';
import { networkFailure, neverConnected } from '../../../../common/http/failure.js';
import { patientFetch } from './patience.js';
import { UnansweredCallError } from '../../../../common/unanswered.js';
import { fetchFollowing } from './redirects.js';

const DEFAULT_TIMEOUT_MS = 30_000;

export async function callHttpTool(
  config: HttpToolConfig,
  args: Record<string, string>,
  broker: CredentialBroker,
  exchange?: HttpExchange,
  onSend?: OnSend,
): Promise<McpCallResult> {
  const params = (config.params ?? []).map(param => (namesTarget(param, config.method) ? { ...param, required: true } : param));
  const timeoutMs = config.timeout_ms ?? DEFAULT_TIMEOUT_MS;
  const url = buildUrl(config.url, args, params);
  // An empty value is no number, boolean or object, and in a path it would address something else.
  const invalid = paramError(params, args, param => param.in === 'path' || (param.format ?? 'string') !== 'string')
    ?? (hasNewDotSegment(config.url, url) ? "A path parameter must not be '.' or '..'" : undefined)
    ?? addressError(url);
  const body = invalid === undefined ? buildBody(params, args) : { error: invalid };
  if ('error' in body) {
    return { content: [{ type: 'text', text: body.error }], isError: true };
  }
  const hasBody = Object.keys(body.params).length > 0 && !['GET', 'DELETE'].includes(config.method);
  const request: HttpRequest = {
    url,
    method: config.method,
    ...(hasBody ? { body: JSON.stringify(body.params) } : {}),
  };
  let sent = false;
  /** The latest attempt that the API may have acted on. It counts even if a later one could not be sent. */
  let unanswered: UnansweredCallError | undefined;
  const send = async (signal: AbortSignal) => {
    const authHeaders = await buildHeaders(config, broker);
    const taken = new Set(Object.keys(authHeaders).map(name => name.toLowerCase()));
    const callerHeaders = Object.fromEntries(
      Object.entries(paramHeaders(config.params, args)).filter(([name]) => !taken.has(name.toLowerCase())),
    );
    const headers = { ...callerHeaders, ...authHeaders };
    signal.throwIfAborted();
    await onSend?.();
    sent = true;
    const init = { ...patientFetch(timeoutMs), method: request.method, headers, body: request.body, signal };
    if (exchange) return fetch(request.url, { ...init, redirect: 'error' });
    return fetchFollowing(request.url, init, config.auth.type === 'header' ? config.auth.name : undefined);
  };
  const attempt = async () => {
    sent = false;
    try {
      const response = exchange ? await exchange(request, send) : await send(AbortSignal.timeout(timeoutMs));
      const text = await response.text();
      if (!response.ok) {
        const safeText = text.slice(0, 512).replace(/[^\x20-\x7E\n]/g, '');
        return { content: [{ type: 'text' as const, text: `HTTP ${response.status}: ${safeText}` }], isError: true };
      }
      return { content: [{ type: 'text' as const, text }] };
    } catch (error) {
      const reason = sent ? networkFailure(error) : undefined;
      if (reason === undefined) throw error;
      if (neverConnected(error)) throw new Error(`The API cannot be reached: ${reason}`, { cause: error });
      unanswered = new UnansweredCallError('The API', reason, { readOnly: config.method === 'GET', cause: error });
      throw unanswered;
    }
  };
  try {
    // One approved entry grants one send. Automatic retries would spend it again.
    return await (exchange ? attempt() : retry(config.retry?.max_attempts ?? 1, config.retry?.backoff_ms ?? 500, attempt));
  } catch (error) {
    throw unanswered ?? error;
  }
}

type BodyResult = { params: Record<string, unknown> } | { error: string };

function buildBody(params: HttpToolConfig['params'], args: Record<string, string>): BodyResult {
  const out: Record<string, unknown> = {};
  for (const param of params) {
    if (param.in !== 'body') continue;
    const value = args[param.name] ?? param.default;
    if (param.format === undefined || param.format === 'string') {
      out[param.name] = value ?? '';
      continue;
    }
    if (value === undefined || value === '') continue;
    try {
      out[param.name] = JSON.parse(value);
    } catch {
      return { error: `Parameter '${param.name}' must be valid JSON` };
    }
  }
  return { params: out };
}

function buildUrl(template: string, args: Record<string, string>, params: HttpToolConfig['params']): string {
  let url = template;
  const queryParams: string[] = [];
  for (const param of params) {
    const value = args[param.name] ?? param.default ?? '';
    if (param.in === 'path') {
      url = url.replaceAll(`{${param.name}}`, encodeURIComponent(value));
    } else if (param.in === 'query' && (args[param.name] || param.default)) {
      queryParams.push(`${encodeURIComponent(param.name)}=${encodeURIComponent(value)}`);
    }
  }
  return queryParams.length ? `${url}${url.includes('?') ? '&' : '?'}${queryParams.join('&')}` : url;
}

/** `fetch` refuses these addresses as well, with an error that repeats the whole address. */
function addressError(url: string): string | undefined {
  if (!URL.canParse(url)) return "The 'url' of this tool is not a valid address";
  const { username, password } = new URL(url);
  return username || password ? "The 'url' of this tool must not contain a user name or a password. Set 'auth' with the type 'basic'" : undefined;
}

/** URL parsers resolve `.` and `..`, so a value that makes such a segment would call another path of the API. */
function hasNewDotSegment(template: string, url: string): boolean {
  const segments = (text: string): string[] => text.split(/[?#]/, 1)[0]!.split('/');
  const declared = segments(template);
  return segments(url).some((segment, i) => segment !== declared[i] && (segment === '.' || segment === '..'));
}

/** Values for params declared `in: header`. Auth headers are applied after these, so a caller cannot override them. */
function paramHeaders(params: HttpToolConfig['params'], args: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const param of params) {
    if (param.in !== 'header') continue;
    const value = args[param.name] ?? param.default;
    if (value) out[param.name] = value;
  }
  return out;
}

async function buildHeaders(config: HttpToolConfig, broker: CredentialBroker): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.auth.type === 'none') return headers;
  const caller = currentCaller();
  const target = { profile: caller?.profile ?? '', agent: caller?.agent ?? null, backend: config.name,
    authenticated: caller?.authenticated === true, tokenId: caller?.tokenId ?? null };
  if (config.auth.type === 'bearer') {
    headers['Authorization'] = `Bearer ${await resolveCredentialSource(config.auth.token, target, broker)}`;
  } else if (config.auth.type === 'basic') {
    const username = await resolveAuthValue(config.auth.username.from);
    const password = await resolveAuthValue(config.auth.password.from);
    headers['Authorization'] = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  } else if (config.auth.type === 'header') {
    headers[config.auth.name] = await resolveCredentialSource(config.auth.value, target, broker);
  }
  return headers;
}

