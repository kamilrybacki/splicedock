import { AsyncLocalStorage } from 'node:async_hooks';
import type { OperationExchange } from '../../../../contracts/outbound/operation/exchange.js';
import type { OnSend } from '../../../../contracts/outbound/on-send.js';
import type { ToolResult } from '../../../../contracts/outbound/tool-result.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ServerCapabilities } from '@modelcontextprotocol/sdk/types.js';
import { skillsClientCapabilities } from './skills.js';
import { createHash } from 'node:crypto';
import { resolveAuthValue } from '../../../secrets/adapters/vault/resolver.js';
import { resolveCredentialSource } from '../../../secrets/adapters/resolution.js';
import type { CredentialBroker } from '../../../secrets/base.js';
import { agentKeyTag } from '../../../secrets/keys.js';
import type { McpProxyToolConfig } from '../../../../config/types.js';
import type { McpToolDef } from '../../../tools/registry.js';
import { currentCaller } from '../../../../common/request/context.js';
import { collectManifest } from './manifest.js';
import { asksForNewSession, callFailure, failureReason, type CallFailure } from './failure.js';
import type { AdmissionService } from '../../../mcp-guard/admission.js';
import { PACKAGE_VERSION } from '../../../../version.js';
import type { McpCallResult, UpstreamCallResult } from '../../../../contracts/internal/mcp/result.js';
export type { McpCallResult, UpstreamCallResult } from '../../../../contracts/internal/mcp/result.js';

/** Who is connecting to the upstream; a minted credential is minted per identity. */
export interface DriverIdentity {
  profile: string;
  agent: string | null;
  /** Caller presented a valid profile-token bearer; minting requires it. */
  authenticated: boolean;
  /** Non-secret token id, audit only. */
  tokenId: string | null;
}

/**
 * Build the auth headers an mcp_proxy upstream needs, from its `auth` config.
 * Upstreams that require a Bearer/Basic/custom header (e.g. a service reached directly on a custom port)
 * would otherwise need a caddy sidecar to inject the credential — with this the
 * proxy sends it directly. Returns {} for `auth: none`.
 *
 * `from:` bindings resolve to the same value for every caller; `mint:` ones go
 * through the credential broker for THIS profile/agent, so two profiles never
 * share an upstream identity.
 */
export async function buildAuthHeaders(
  auth: McpProxyToolConfig['auth'] | undefined,
  identity: DriverIdentity,
  backend: string,
  broker: CredentialBroker,
): Promise<Record<string, string>> {
  // `auth` is undefined only for configs built outside zod (defaults apply the
  // literal { type: 'none' } in production); treat both as "no auth".
  if (!auth || auth.type === 'none') return {};
  const target = { profile: identity.profile, agent: identity.agent, backend, authenticated: identity.authenticated, tokenId: identity.tokenId };
  if (auth.type === 'bearer') {
    return { Authorization: `Bearer ${await resolveCredentialSource(auth.token, target, broker)}` };
  }
  if (auth.type === 'basic') {
    const username = await resolveAuthValue(auth.username.from);
    const password = await resolveAuthValue(auth.password.from);
    return { Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` };
  }
  if (auth.type === 'header') {
    return { [auth.name]: await resolveCredentialSource(auth.value, target, broker) };
  }
  return {};
}

/** True when any part of this auth comes from the credential broker. Only then
 *  can the value change under a live connection and require a fresh session. */
export function usesMintedCredential(auth: McpProxyToolConfig['auth'] | undefined): boolean {
  if (!auth) return false;
  if (auth.type === 'bearer') return 'mint' in auth.token;
  if (auth.type === 'header') return 'mint' in auth.value;
  return false;
}

/** Hash of the resolved headers. The values themselves are never kept here. */
export function authFingerprint(headers: Record<string, string>): string {
  const canonical = Object.entries(headers)
    .map(([name, value]) => [name.toLowerCase(), value] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${name}:${value}`)
    .join('\n');
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * Cache key for a shared driver map. A profile with its own credential needs a
 * separate upstream connection — a driver carries exactly one credential set,
 * so sharing it across profiles or agents would send the wrong identity.
 * Callers without an override keep the bare backend name and share the
 * tool-level connection. The NUL separator cannot appear in a tool or profile
 * name, and the agent is last and tagged, so "no agent" never equals a label.
 */
export const DRIVER_KEY_SEPARATOR = '\u0000';

/** Who a per-identity driver is built for. */
export interface DriverKeyIdentity {
  profile: string;
  agent: string | null;
}

export function proxyDriverKey(namespace: string, identity?: DriverKeyIdentity): string {
  if (identity === undefined) return namespace;
  return [namespace, identity.profile, agentKeyTag(identity.agent)].join(DRIVER_KEY_SEPARATOR);
}

/** Backend name from a driver cache key, for status/listing callers. */
export function proxyDriverNamespace(key: string): string {
  return key.split(DRIVER_KEY_SEPARATOR)[0]!;
}

/** One `tools/call` on its way out. */
interface OutgoingCall {
  readonly params: { name: string; arguments: Record<string, unknown> };
  readonly onSend: OnSend | undefined;
  /** The URL that Code Mode preflight reviewed: only this request may leave, and only once. */
  readonly reviewedUrl?: string;
  /** Whether the request left the gateway. */
  sent: boolean;
}

interface ManifestTool { name: string; description?: string; inputSchema: McpToolDef['inputSchema'] }

export class McpProxyDriver {
  private readonly outgoing = new AsyncLocalStorage<OutgoingCall>();
  /** Requests running on each session. A replaced session closes after its last one. */
  private readonly inFlight = new Map<Client, number>();
  private client: Client | null = null;
  private toolDefs: McpToolDef[] = [];
  private knownTools = new Set<string>();
  // True while the last assessment left this connection unadmitted (a hold, a deny or a lost race).
  private assessmentUnadmitted = false;
  /** Capabilities the upstream reported on the current session, if connected. */
  private serverCapabilities: ServerCapabilities | undefined;
  /** Fingerprint of the headers this session was opened with (minted auth only). */
  private authFingerprint: string | null = null;

  constructor(
    private readonly config: McpProxyToolConfig,
    private readonly broker: CredentialBroker,
    private readonly pinnedPodIp?: string,
    private readonly identity: DriverIdentity = { profile: '', agent: null, authenticated: false, tokenId: null },
    /** Optional MCP Guard admission; absent means the unguarded path, unchanged. */
    private readonly guard?: AdmissionService,
    /**
     * The auth the operator declared, when `config.auth` is not it. Only the admission subject
     * reads this: how one driver connects must not change what is being admitted.
     */
    private readonly declaredAuth: McpProxyToolConfig['auth'] = config.auth,
  ) {}

  /**
   * Identity for credential minting. A driver is shared across sessions, so the
   * token it was built with may not be the current caller's: when a request
   * context exists its token is used, otherwise (background reconnect) the
   * identity captured at construction. Profile and agent stay as constructed.
   */
  private mintIdentity(): DriverIdentity {
    const caller = currentCaller();
    if (!caller) return this.identity;
    return { ...this.identity, authenticated: caller.authenticated === true, tokenId: caller.tokenId };
  }

  private connecting: Promise<void> | null = null;

  /** Single-flight: concurrent callers share one session and one manifest assessment. */
  connect(): Promise<void> {
    if (!this.connecting) {
      this.connecting = this.connectOnce().finally(() => { this.connecting = null; });
    }
    return this.connecting;
  }

  private async connectOnce(): Promise<void> {
    const host = this.pinnedPodIp ?? this.config.service_dns;
    // Declare the skills extension (extensions + experimental) so an upstream that serves skills negotiates
    // it on connect; a server without it simply ignores the unknown capability.
    const client = new Client(
      { name: 'splicedock', version: PACKAGE_VERSION },
      { capabilities: skillsClientCapabilities() },
    );
    // The upstream child is spawned per HTTP session and reads its credential
    // from the initialize request, so the session is bound to one credential
    // value. Remember which one, to notice a rotation (see callTool).
    if (usesMintedCredential(this.config.auth)) {
      this.authFingerprint = authFingerprint(await buildAuthHeaders(this.config.auth, this.mintIdentity(), this.config.name, this.broker));
    } else {
      this.authFingerprint = null;
    }
    // Resolve on every transport request, including reconnects and retries.
    const upstreamFetch: typeof fetch = async (input, init) => {
      const call = this.outgoing.getStore();
      if (call?.reviewedUrl !== undefined) {
        const destination = input instanceof Request ? input.url : String(input);
        const rpc = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        if (call.sent || destination !== call.reviewedUrl || init?.method !== 'POST' ||
            rpc?.method !== 'tools/call' || JSON.stringify(rpc.params) !== JSON.stringify(call.params)) {
          throw Error('Unexpected transport request during Code Mode replay');
        }
      }
      const headers = new Headers(init?.headers);
      for (const [name, value] of Object.entries(await buildAuthHeaders(this.config.auth, this.mintIdentity(), this.config.name, this.broker))) headers.set(name, value);
      if (call && !call.sent) {
        await call.onSend?.();
        call.sent = true;
      }
      return fetch(input, { ...init, headers, ...(call?.reviewedUrl !== undefined ? { redirect: 'error' as const } : {}) });
    };

    if (this.config.transport === 'sse') {
      // SSE transport: supergateway-style GET /sse stream.
      // Close and wait briefly on error so supergateway has time to process the
      // SSE stream teardown — rapid retry otherwise opens a second connection
      // while the first is still live, crashing supergateway with
      // "Already connected to a transport".
      const sseUrl = new URL(`http://${host}:${this.config.port}/sse`);
      const transport = new SSEClientTransport(sseUrl, { fetch: upstreamFetch, eventSourceInit: { fetch: upstreamFetch } });
      try {
        await client.connect(transport);
        await this.publishSession(client);
      } catch (err) {
        try { await transport.close(); } catch { /* ignore */ }
        await new Promise(res => setTimeout(res, 1500));
        throw err;
      }
      return;
    }

    const url = new URL(`http://${host}:${this.config.port}/mcp`);
    const transport = new StreamableHTTPClientTransport(url, { fetch: upstreamFetch });
    try {
      await client.connect(transport);
      await this.publishSession(client);
    } catch (err) {
      try { await transport.close(); } catch { /* ignore */ }
      throw err;
    }
  }

  /** Calls use a session only after its tools are listed and, with a guard, assessed. */
  private async publishSession(client: Client): Promise<void> {
    await this.refreshTools(client);
    this.serverCapabilities = client.getServerCapabilities();
    this.client = client;
  }

  /** The current session, opened when there is none. */
  private async session(): Promise<Client> {
    if (!this.client) await this.connect();
    if (!this.client) throw new Error(`Proxy '${this.config.name}' is not connected`);
    return this.client;
  }

  /** Runs one request on a session and keeps the session open until it ends. */
  private async using<T>(client: Client, request: (client: Client) => Promise<T>): Promise<T> {
    this.inFlight.set(client, (this.inFlight.get(client) ?? 0) + 1);
    try {
      return await request(client);
    } finally {
      const left = (this.inFlight.get(client) ?? 1) - 1;
      if (left > 0) this.inFlight.set(client, left);
      else {
        this.inFlight.delete(client);
        if (this.client !== client) this.close(client);
      }
    }
  }

  /**
   * New calls no longer use this session, and the ones that run on it can finish. Not over SSE:
   * some of those servers break when a second connection opens, so the first one closes at once.
   */
  private retire(client: Client): void {
    if (this.client === client) {
      this.client = null;
      this.serverCapabilities = undefined;
    }
    if (this.config.transport === 'sse' || !this.inFlight.has(client)) this.close(client);
  }

  private close(client: Client): void {
    void client.close().catch(() => undefined); // Best effort: nothing uses it any more.
  }

  private async reopen(): Promise<void> {
    if (this.client) this.retire(this.client);
    await this.connect();
  }

  async disconnect(): Promise<void> {
    try { await this.client?.close(); } catch { /* best-effort */ }
    this.client = null;
    this.toolDefs = [];
    this.knownTools.clear();
    this.serverCapabilities = undefined;
    this.authFingerprint = null;
  }

  /** Capabilities of the current session, or undefined when not connected. */
  getServerCapabilities(): ServerCapabilities | undefined {
    return this.serverCapabilities;
  }

  /**
   * Run a request against the live upstream client, reconnecting on demand and
   * once after a dropped session, like callTool. Skills reads use this so they
   * share the authenticated transport and reconnect path; they are not Code
   * Mode calls and stay outside the reviewed-call guard.
   */
  async runWithClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
    if (await this.mintedCredentialRotated()) await this.reopen();
    const client = await this.session();
    try {
      return await this.using(client, fn);
    } catch {
      this.retire(client);
      return await this.using(await this.session(), fn);
    }
  }

  getToolDefs(): McpToolDef[] { return this.toolDefs; }

  /** Returns the cached tool definitions. Useful for refresh-service callers that connect, list, then disconnect. */
  async listTools(): Promise<McpToolDef[]> { return this.toolDefs; }

  /**
   * A driver is shared across sessions, so the identity it was built with does
   * not describe the caller of this request. Minted upstream auth is only used
   * on behalf of a caller authenticated by a profile-token bearer.
   */
  private assertCallerMayUseMintedAuth(): void {
    if (usesMintedCredential(this.config.auth) && currentCaller()?.authenticated !== true) {
      throw new Error('credential_identity_unauthenticated');
    }
  }

  async callReviewedTool(
    namespacedName: string, args: Record<string, unknown>, exchange: OperationExchange, signal: AbortSignal, onSend?: OnSend,
  ): Promise<ToolResult> {
    this.assertCallerMayUseMintedAuth();
    const name = namespacedName.replace(`${this.config.name}__`, '');
    if (this.config.transport === 'sse') {
      return { content: [{ type: 'text', text: 'Code Mode preflight does not support MCP servers over SSE' }], isError: true };
    }
    let client: Client;
    try { client = await this.session(); } catch { return this.notConnected(); }
    if (!this.knownTools.has(name)) return this.notAdmitted(name);
    const host = this.pinnedPodIp ?? this.config.service_dns;
    const url = new URL(`http://${host}:${this.config.port}/mcp`).href;
    const params = { name, arguments: args };
    return exchange({ driver: 'mcp_proxy', url, method: 'tools/call', params }, async () => {
      signal.throwIfAborted();
      if (this.client !== client || await this.mintedCredentialRotated() || this.client !== client) {
        throw Error('MCP session changed before reviewed call');
      }
      const call: OutgoingCall = { params, onSend, reviewedUrl: url, sent: false };
      try {
        const result = await this.using(client, c => this.outgoing.run(call, () => c.callTool(params, undefined, { signal })));
        if (!call.sent) throw Error('MCP reviewed call did not reach the checked transport');
        return result as ToolResult;
      } catch (error) {
        this.failed(client, error, call.sent); // Never sent again: the review covers one request.
        throw error;
      }
    });
  }

  async callTool(namespacedName: string, args: Record<string, unknown>, onSend?: OnSend): Promise<UpstreamCallResult> {
    this.assertCallerMayUseMintedAuth();
    const originalName = namespacedName.replace(`${this.config.name}__`, '');
    if (!this.knownTools.has(originalName) && this.assessmentUnadmitted) {
      // The caller already passed the database guard, so a lost assessment race may have left this cached
      // driver empty although the upstream is admitted: re-assess once before giving up.
      try { await this.reopen(); } catch { /* fall through to not-found */ }
    }
    if (!this.knownTools.has(originalName)) return this.notAdmitted(originalName);
    if (!this.client) {
      // Nothing reopens a lost session in the background (e.g. the upstream pod rolled while
      // this proxy was idle), so open it here. Without this the upstream would stay unusable
      // until the whole process is restarted.
      try { await this.connect(); } catch { return this.notConnected(); }
    }
    // A minted credential has refreshed since this session opened: the upstream
    // child still holds the old value, so re-open the session before calling.
    if (await this.mintedCredentialRotated()) {
      try { await this.reopen(); } catch { return this.notConnected(); }
    }
    return await this.deliver(originalName, args, onSend);
  }

  /**
   * Sends one call. The upstream session can drop out from under the cached client: an idle SSE
   * EventSource closes silently (next POST → 503 "No active SSE connection"), and a stateful
   * Streamable HTTP upstream that restarts or expires its session returns 404 `session_not_found`.
   * It did not take the call then, so the call goes out again on a new session. After any other
   * failure it can have run, and only `retry` in the config allows a second attempt.
   */
  private async deliver(name: string, args: Record<string, unknown>, onSend: OnSend | undefined): Promise<UpstreamCallResult> {
    const params = { name, arguments: args };
    const definition = this.toolDefinition(name);
    const { max_attempts: max = 1, backoff_ms: backoff = 500 } = this.config.retry ?? {};
    let attempt = 1;
    let resent = false;
    let unanswered: { error: unknown } | undefined;
    for (;;) {
      // A new session re-assesses the manifest; a hold or deny empties knownTools. Never send
      // the arguments to an upstream that is no longer admitted, and never against another
      // definition than the caller wrote them for.
      let client: Client;
      try {
        client = await this.session();
      } catch (error) {
        if (unanswered) return this.withoutResult(unanswered.error);
        throw error;
      }
      if (!this.knownTools.has(name) || this.toolDefinition(name) !== definition) {
        return unanswered ? this.withoutResult(unanswered.error) : this.notAdmitted(name);
      }
      const call: OutgoingCall = { params, onSend, sent: false };
      try {
        return await this.using(client, c => this.outgoing.run(call, () => c.callTool(params))) as UpstreamCallResult;
      } catch (error) {
        const failure = this.failed(client, error, call.sent);
        if (failure === 'unknown') unanswered = { error };
        if (failure === 'not_run' && !resent) resent = true;
        else if (attempt < max) await new Promise(res => setTimeout(res, backoff * 2 ** (attempt++ - 1)));
        else if (failure !== 'answered' && unanswered) return this.withoutResult(unanswered.error);
        else throw error;
      }
    }
  }

  /** Classifies a failed call. After an answer the session is fine, otherwise the next call opens a new one. */
  private failed(client: Client, error: unknown, sent: boolean): CallFailure {
    const failure = sent ? callFailure(error) : 'not_run';
    if (failure !== 'answered' || asksForNewSession(error)) this.retire(client);
    return failure;
  }

  private withoutResult(error: unknown): McpCallResult {
    const text = `Upstream '${this.config.name}' returned no result: ${failureReason(error)}. ` +
      'The call may have taken effect, so check the state there before you send it again.';
    return { content: [{ type: 'text', text }], isError: true };
  }

  private notConnected(): McpCallResult {
    return { content: [{ type: 'text', text: `Proxy '${this.config.name}' is not connected` }], isError: true };
  }

  private toolDefinition(originalName: string): string | undefined {
    const def = this.toolDefs.find(t => t.name === `${this.config.name}__${originalName}`);
    return def === undefined ? undefined : JSON.stringify(def);
  }

  private notAdmitted(originalName: string): McpCallResult {
    return { content: [{ type: 'text', text: `Tool '${originalName}' not found on upstream '${this.config.name}'` }], isError: true };
  }

  private async mintedCredentialRotated(): Promise<boolean> {
    if (usesMintedCredential(this.config.auth) === false || this.authFingerprint === null) return false;
    const current = authFingerprint(await buildAuthHeaders(this.config.auth, this.mintIdentity(), this.config.name, this.broker));
    return current !== this.authFingerprint;
  }

  private async refreshTools(client: Client): Promise<void> {
    if (!this.guard) {
      // Guard off: the original single listTools call, no pagination drain, no prompts.
      const { tools } = await client.listTools();
      this.publishTools(tools as unknown as ReadonlyArray<ManifestTool>);
      return;
    }
    const capabilities = client.getServerCapabilities();
    const manifest = await collectManifest({
      listTools: p => client.listTools(p) as never,
      listPrompts: p => client.listPrompts(p) as never,
      hasPrompts: capabilities?.prompts !== undefined,
    });
    const outcome = await this.guard.admit({
      subjectKey: `mcp_proxy:${this.config.name}`,
      manifest,
      sections: {
        // Endpoint and auth scope are part of the admitted subject; credential values never are.
        identity: { name: this.config.name, service_dns: this.config.service_dns, port: this.config.port, transport: this.config.transport ?? 'streamable_http' },
        capabilities: JSON.parse(JSON.stringify(capabilities ?? {})),
        execution: {},
        policy: { auth: this.declaredAuth?.type ?? 'none', ...(this.declaredAuth?.type === 'header' ? { authHeader: this.declaredAuth.name } : {}) },
      },
      facts: { manifest: JSON.parse(JSON.stringify(manifest)), subject: { hosts: [this.config.service_dns], packages: [] } },
    });
    if (!outcome.admitted) {
      // Fail closed: an unadmitted manifest exposes nothing.
      this.knownTools.clear();
      this.toolDefs = [];
      this.assessmentUnadmitted = true;
      return;
    }
    this.assessmentUnadmitted = false;
    this.publishTools(manifest.tools as unknown as ReadonlyArray<ManifestTool>);
  }

  private publishTools(tools: ReadonlyArray<ManifestTool>): void {
    this.knownTools.clear();
    const namespaceHint = this.config.description ? `[${this.config.name}: ${this.config.description}] ` : '';
    this.toolDefs = tools.map(tool => {
      this.knownTools.add(tool.name);
      return {
        name: `${this.config.name}__${tool.name}`,
        description: `${namespaceHint}${tool.description ?? ''}`.trim() || undefined,
        inputSchema: tool.inputSchema,
      };
    });
  }
}
