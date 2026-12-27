import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, openSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runDemoAgent, type Say } from './demo-agent.js';
import { demoConfig, DEMO_PROFILE } from './demo-config.js';
import { startDemoDatabase } from './demo-database.js';
import type { Env } from './env-config.js';

const MCP_PORT = 8788;
const ADMIN_PORT = 8789;
const START_TIMEOUT_MS = 60_000;
/** The pretend agent keeps a request open while it waits for a person. Do not hold up Ctrl-C for it. */
const DRAIN_MS = 500;
/** Below the ten seconds that `docker stop` allows. */
const STOP_TIMEOUT_MS = 5000;
const TOKEN_SECONDS = 24 * 3600;
/** The image sets this: a port published by a container only reaches a process that listens on every interface. */
const HOST_VARIABLE = 'SPLICEDOCK_DEMO_HOST';

export interface DemoOptions {
  readonly env: Env;
  readonly say: Say;
  /** Aborted when the visitor stops the demo. */
  readonly signal: AbortSignal;
  /** Command line of the gateway; tests run it from the sources. */
  readonly gateway?: readonly string[];
}

/** The wanted port, or any free one when something else already uses it. */
async function freePort(wanted: number, host: string): Promise<number> {
  const probe = async (port: number): Promise<number> => {
    const server = createServer();
    server.listen(port, host);
    await once(server, 'listening');
    const found = (server.address() as AddressInfo).port;
    server.close();
    await once(server, 'close');
    return found;
  };
  return await probe(wanted).catch(async () => await probe(0));
}

/** How this process reaches a server that listens on `host`. */
export function reachable(host: string): string {
  if (host === '0.0.0.0' || host === '::') return '127.0.0.1';
  return host.includes(':') ? `[${host}]` : host;
}

/** Only what a process needs to run: no Splicedock setting or credential of the visitor reaches the demo. */
function gatewayEnv(env: Env, own: Record<string, string>): Record<string, string> {
  const kept = ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'LANG'].flatMap(name => env[name] === undefined ? [] : [[name, env[name]] as const]);
  return { ...Object.fromEntries(kept), ...own };
}

async function untilReady(urls: readonly string[], child: ChildProcess, signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('the gateway stopped while starting');
    const answers = await Promise.all(urls.map(async url => await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]) }).then(() => true, () => false)));
    signal.throwIfAborted();
    if (answers.every(Boolean)) return;
    await delay(150, undefined, { signal });
  }
  throw new Error('the gateway did not become ready');
}

async function profileToken(admin: string, adminToken: string, agent: string): Promise<string> {
  const response = await fetch(`${admin}/api/v1/profile-tokens`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ profile: DEMO_PROFILE, agent, expires_in_seconds: TOKEN_SECONDS }),
  });
  if (response.status !== 201) throw new Error(`could not create a profile token (HTTP ${response.status})`);
  return ((await response.json()) as { data: { token: string } }).data.token;
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), STOP_TIMEOUT_MS);
  await exited;
  clearTimeout(timer);
}

/** Starts a gateway with made-up data, lets a pretend agent use it, and removes everything when stopped. */
export async function runDemo({ env, say, signal, gateway = [process.execPath, fileURLToPath(new URL('./main.js', import.meta.url))] }: DemoOptions): Promise<number> {
  const host = env[HOST_VARIABLE] ?? '127.0.0.1';
  const dir = await mkdtemp(join(tmpdir(), 'splicedock-demo-'));
  const log = join(dir, 'gateway.log');
  const database = await startDemoDatabase();
  let child: ChildProcess | undefined;
  try {
    const mcpPort = await freePort(MCP_PORT, host);
    const adminPort = await freePort(ADMIN_PORT, host);
    const adminToken = randomBytes(24).toString('hex');
    const config = join(dir, 'splicedock.yaml');
    await writeFile(config, demoConfig({ host, mcpPort, adminPort, databaseUrl: database.url }), { mode: 0o600 });
    const output = openSync(log, 'a', 0o600);
    const [command = process.execPath, ...args] = gateway;
    child = spawn(command, args, {
      env: gatewayEnv(env, {
        SPLICEDOCK_CONFIG: config, SPLICEDOCK_DB_PATH: join(dir, 'splicedock.db'), SPLICEDOCK_BIN: join(dir, 'bin'), SPLICEDOCK_ADMIN_TOKEN: adminToken,
        SPLICEDOCK_DRAIN_TIMEOUT_MS: String(DRAIN_MS),
      }),
      stdio: ['ignore', output, output],
    });
    closeSync(output);
    const failed = once(child, 'error').then(([error]) => { throw error; });
    failed.catch(() => undefined);
    say('Starting Splicedock with a made-up database, away from your own data.');
    const admin = `http://${reachable(host)}:${adminPort}`;
    const mcpUrl = `http://${reachable(host)}:${mcpPort}/mcp`;
    await Promise.race([failed, untilReady([`${admin}/api/v1/health`, mcpUrl], child, signal)]);
    const agentToken = await profileToken(admin, adminToken, 'demo-agent');
    const ownToken = await profileToken(admin, adminToken, 'my-agent');
    const approvalsUrl = `${admin}/admin/approvals`;
    say(['', `  Admin UI   ${admin}/admin/`, `  Token      ${adminToken}`, '', 'A pretend agent is using the database now:', ''].join('\n'));
    const gone = once(child, 'exit').then(() => { if (!signal.aborted) throw new Error('the gateway stopped'); });
    gone.catch(() => undefined);
    const stopped = once(signal, 'abort');
    await Promise.race([gone, stopped, runDemoAgent({ mcpUrl, token: agentToken, approvalsUrl, say })]);
    if (!signal.aborted) {
      say(['', 'Try it with your own agent, for example Claude Code:', '', `  claude mcp add --transport http splicedock-demo ${mcpUrl} --header "Authorization: Bearer ${ownToken}"`, '', 'Then ask it to clean up the orders table. Ctrl-C stops the demo and deletes its files.'].join('\n'));
      await Promise.race([gone, stopped]);
    }
    return 0;
  } catch (error) {
    if (signal.aborted) return 0;
    say(`The demo failed: ${error instanceof Error ? error.message : String(error)}`);
    say(readFileSync(log, { encoding: 'utf8', flag: 'a+' }).split('\n').slice(-15).join('\n'));
    return 1;
  } finally {
    if (child) await stop(child);
    database.close();
    await rm(dir, { recursive: true, force: true });
  }
}
