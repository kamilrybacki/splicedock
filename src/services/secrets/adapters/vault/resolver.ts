import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { given } from '../../../../common/env.js';
import { networkFailure } from '../../../../common/http/failure.js';
import { logger } from '../../../../common/logger.js';

/**
 * Resolves auth references at call time.
 * NEVER cache resolved values. NEVER log resolved values.
 *
 * Supported formats:
 *   env:FOO                             — read FOO from process env
 *   vault:secret/data/example/github    — read 'value' field from Vault KV v2
 *   vault:secret/data/example/github#runner_pat
 *                                       — read 'runner_pat' field from Vault KV v2
 */
export async function resolveAuthValueRaw(from: string, signal?: AbortSignal): Promise<string> {
  if (from.startsWith('env:')) {
    const varName = from.slice(4);
    const value = process.env[varName];
    if (!value) throw new Error('secret_missing');
    return value;
  }
  if (from.startsWith('vault:')) {
    return resolveVaultSecret(from.slice(6), signal);
  }
  throw new Error('secret_missing');
}

async function resolveVaultSecret(ref: string, signal?: AbortSignal): Promise<string> {
  // `secret/data/example/github#runner_pat` — path before #, field after.
  const [path, field = 'value'] = ref.split('#');
  const response = await vaultRequest(path!, {}, signal);
  if (!response.ok) {
    if (response.status === 404) {
      logger.warn('vault secret not found');
      throw new Error('secret_missing');
    }
    logger.warn('vault request failed', { status: response.status });
    throw new Error(`Vault returned HTTP ${response.status}`);
  }
  const body = await response.json().catch((error: unknown) => { throw noAnswer(error, signal); }) as { data?: { data?: Record<string, string> } };
  const value = body?.data?.data?.[field];
  if (typeof value !== 'string' || value === '') {
    throw new Error('secret_missing');
  }
  return value;
}

/** Sends a request with the gateway's token. Without an answer the caller gets only a code, so the log has to say why. */
export async function vaultRequest(path: string, init: { method?: string; body?: string }, signal?: AbortSignal): Promise<Response> {
  const addr = given(process.env['VAULT_ADDR'])?.replace(/\/+$/, '');
  if (!addr) throw unavailable({ reason: 'VAULT_ADDR is not set' });
  const token = await vaultToken(addr, signal);
  try {
    return await fetch(`${addr}/v1/${path}`, {
      ...init,
      headers: { 'X-Vault-Token': token, 'Content-Type': 'application/json' },
      signal: signal ?? AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw noAnswer(error, signal);
  }
}

/** The caller of an aborted request reports the timeout itself. */
const noAnswer = (error: unknown, signal: AbortSignal | undefined): unknown => (signal?.aborted ? error : unavailable(failureOf(error)));

interface Failure { reason: string; status?: number; code?: string }

function unavailable(failure: Failure): Error {
  logger.warn('vault unavailable', { ...failure });
  return new Error('vault_unavailable');
}

/** Vault answered a login, but gave no token. */
class LoginError extends Error {
  constructor(readonly reason: string, readonly status: number) { super(`${reason} (HTTP ${status})`); }
}

function failureOf(error: unknown): Failure {
  if (error instanceof LoginError) return { reason: error.reason, status: error.status };
  if (error instanceof SyntaxError) return { reason: 'the answer is not from Vault' };
  // `fetch` raises these before it sends anything. Its text can hold the token.
  if ([undefined, 'unknown scheme'].includes(networkFailure(error))) return { reason: 'VAULT_ADDR or the Vault token is not valid' };
  const code = (error as { cause?: { code?: unknown } }).cause?.code;
  return { reason: 'Vault cannot be reached', ...(typeof code === 'string' ? { code } : {}) };
}

/**
 * Token precedence: VAULT_TOKEN env, AppRole (VAULT_ROLE_ID/VAULT_SECRET_ID env or
 * ~/.vault-approle.yml), ~/.vault-token, then (in a pod) Kubernetes
 * auth with the projected ServiceAccount token. AppRole and Kubernetes tokens are cached
 * in memory and re-issued before expiry; never persisted or logged.
 */
async function vaultToken(addr: string, signal?: AbortSignal): Promise<string> {
  const fixed = given(process.env['VAULT_TOKEN']);
  if (fixed) return fixed;
  let failure: Failure = { reason: 'no Vault token found' };
  const login = async (method: LoginMethod, credentials: Credentials | undefined): Promise<string | undefined> => {
    if (!credentials) return undefined;
    const cached = cachedTokens.get(method);
    if (cached && cached.expiresAt > Date.now()) return cached.token;
    try {
      return await requestToken(addr, method, credentials, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      failure = failureOf(error);
      logger.warn(`vault ${method} login failed`, { ...failure });
      return undefined;
    }
  };
  // A stale AppRole (expired secret_id, rotated role) must not shadow a valid ~/.vault-token,
  // so the next source is tried instead of failing every vault: reference.
  const token = await login('approle', appRole()) ?? readHomeFile('.vault-token') ?? await login('kubernetes', serviceAccount());
  if (!token) throw unavailable(failure);
  return token;
}

type LoginMethod = 'approle' | 'kubernetes';
type Credentials = Record<string, string>;

const TIMEOUT_MS = 3_000;
const REFRESH_MARGIN_MS = 60_000;
const DEFAULT_K8S_SA_TOKEN_PATH = '/var/run/secrets/kubernetes.io/serviceaccount/token';
const DEFAULT_K8S_ROLE = 'splicedock';
const cachedTokens = new Map<LoginMethod, { token: string; expiresAt: number }>();

/** Test hook. */
export function resetVaultTokenCache(): void {
  cachedTokens.clear();
}

async function requestToken(addr: string, method: LoginMethod, credentials: Credentials, signal?: AbortSignal): Promise<string> {
  const response = await fetch(`${addr}/v1/auth/${method}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(credentials),
    signal: signal ?? AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new LoginError('Vault refused the login', response.status);
  const body = await response.json() as { auth?: { client_token?: string; lease_duration?: number } };
  const token = body?.auth?.client_token;
  if (!token) throw new LoginError('Vault returned no token', response.status);
  const leaseMs = (body.auth?.lease_duration ?? 0) * 1000;
  cachedTokens.set(method, { token, expiresAt: Date.now() + Math.max(leaseMs - REFRESH_MARGIN_MS, 0) });
  return token;
}

function appRole(): Credentials | undefined {
  const envRole = given(process.env['VAULT_ROLE_ID']);
  const envSecret = given(process.env['VAULT_SECRET_ID']);
  if (envRole && envSecret) return { role_id: envRole, secret_id: envSecret };
  const file = readHomeFile('.vault-approle.yml') ?? '';
  // Minimal parse, for lines like `role_id: "..."`.
  const field = (name: string): string | undefined => new RegExp(`^${name}:\\s*["']?([^"'\\s#]+)["']?`, 'm').exec(file)?.[1];
  const [role_id, secret_id] = [field('role_id'), field('secret_id')];
  return role_id && secret_id ? { role_id, secret_id } : undefined;
}

/**
 * Last-resort source for in-cluster pods: the projected ServiceAccount token, for the role
 * SPLICEDOCK_VAULT_K8S_ROLE (same default as the vault-token mint script). Outside a pod the
 * file is absent.
 */
function serviceAccount(): Credentials | undefined {
  const jwt = readText(given(process.env['SPLICEDOCK_SA_TOKEN_PATH']) ?? DEFAULT_K8S_SA_TOKEN_PATH);
  return jwt ? { jwt, role: given(process.env['SPLICEDOCK_VAULT_K8S_ROLE']) ?? DEFAULT_K8S_ROLE } : undefined;
}

const readHomeFile = (name: string): string | undefined => readText(join(homedir(), name));

/** The trimmed text of a file. Undefined when it is empty or cannot be read. */
function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf-8').trim() || undefined;
  } catch {
    return undefined;
  }
}

export { requireSecret as resolveAuthValue } from './guard.js';
