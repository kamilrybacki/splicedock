import { createServer } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';

/** Thrown by the process.exit stub so code after an exit call does not keep running. */
class ExitHalt extends Error {}

const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;
type Signal = (typeof SIGNALS)[number];
type SignalListener = ReturnType<typeof process.listeners>[number];

export const ADMIN_TOKEN = 'boot-test-admin-token';

export interface BootOptions {
  /** Merged over the minimal config (server ports/hosts are always overridden). */
  readonly config?: Readonly<Record<string, unknown>>;
  /** Extra environment for the process (stubbed, restored on cleanup). */
  readonly env?: Readonly<Record<string, string>>;
  /** Runs after the temp dir and ports exist, before the config is written. */
  readonly prepare?: (paths: BootPaths) => Promise<Record<string, unknown> | undefined>;
  /** Write raw text instead of a JSON config (for invalid-config boots). */
  readonly rawConfig?: string;
  /** process.argv[2] for this boot (main.ts switches to its `db` CLI on 'db'). */
  readonly subcommand?: string;
  /** Skip writing the config file, so SPLICEDOCK_CONFIG points at a missing path. */
  readonly omitConfig?: boolean;
}

export interface BootPaths {
  readonly dir: string;
  readonly dbPath: string;
  readonly mcpPort: number;
  readonly adminPort: number;
}

export interface Booted extends BootPaths {
  readonly mcpUrl: string;
  readonly adminUrl: string;
  /** Resolves with the code of the first process.exit call. */
  readonly exited: Promise<number>;
  /** Everything main.ts wrote to stdout (JSON log lines, CLI usage text). */
  readonly output: string[];
  /** Fire the handlers main.ts registered for a signal. */
  signal(name: Signal): void;
  /** SIGTERM through the real handler; resolves with the exit code. */
  shutdown(): Promise<number>;
  /** Undo every process-level side effect and delete the temp dir. Idempotent. */
  cleanup(): Promise<void>;
}

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const addr = probe.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

function addedListeners(name: string, before: readonly SignalListener[]): SignalListener[] {
  return process.listeners(name as Signal).filter((l) => !before.includes(l));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Import src/main.ts for real (it runs at import time and reads the process
 * environment), with process.exit stubbed and its signal handlers captured.
 * Resolves as soon as the module is importing; use waitReady() or `exited`.
 */
export async function bootMain(options: BootOptions = {}): Promise<Booted> {
  const dir = await mkdtemp(join(tmpdir(), 'splicedock-boot-'));
  const [mcpPort, adminPort] = [await freePort(), await freePort()];
  const dbPath = join(dir, 'splicedock.db');
  const paths: BootPaths = { dir, dbPath, mcpPort, adminPort };
  const extra = (await options.prepare?.(paths)) ?? {};
  const config = {
    ...options.config,
    ...extra,
    server: {
      consent: { enabled: false },
      require_profile_token: false,
      ...(options.config?.['server'] as Record<string, unknown> | undefined),
      port: mcpPort,
      admin_port: adminPort,
      host: '127.0.0.1',
      admin_host: '127.0.0.1',
    },
  };
  const configPath = join(dir, 'splicedock.json');
  if (options.omitConfig !== true) await writeFile(configPath, options.rawConfig ?? JSON.stringify(config));

  vi.stubEnv('SPLICEDOCK_CONFIG', configPath);
  vi.stubEnv('SPLICEDOCK_DB_PATH', dbPath);
  vi.stubEnv('SPLICEDOCK_ADMIN_TOKEN', ADMIN_TOKEN);
  vi.stubEnv('SPLICEDOCK_LOG_LEVEL', 'error');
  vi.stubEnv('SPLICEDOCK_DB_DSN', undefined);
  vi.stubEnv('SPLICEDOCK_REQUIRE_POSTGRES', undefined);
  for (const [key, value] of Object.entries(options.env ?? {})) vi.stubEnv(key, value);

  const before = new Map<Signal, SignalListener[]>(SIGNALS.map((s) => [s, process.listeners(s)]));
  const rejectionListeners = process.listeners('unhandledRejection');
  const unexpected: unknown[] = [];
  process.removeAllListeners('unhandledRejection');
  const onRejection = (reason: unknown): void => {
    // The process.exit stub throws after recording the code; that rejection is expected.
    if (!(reason instanceof ExitHalt)) unexpected.push(reason);
  };
  process.on('unhandledRejection', onRejection);

  let resolveExit: (code: number) => void = () => undefined;
  const exited = new Promise<number>((resolve) => { resolveExit = resolve; });
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
    resolveExit(typeof code === 'number' ? code : Number(code ?? 0));
    throw new ExitHalt('process.exit stubbed');
  });

  const output: string[] = [];
  const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    output.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  });
  const argv = process.argv;
  if (options.subcommand !== undefined) process.argv = [argv[0] ?? 'node', argv[1] ?? 'main', options.subcommand];

  let cleaned = false;
  const cleanup = async (): Promise<void> => {
    if (cleaned) return;
    cleaned = true;
    for (const s of SIGNALS) for (const l of addedListeners(s, before.get(s) ?? [])) process.removeListener(s, l);
    await sleep(0);
    process.removeListener('unhandledRejection', onRejection);
    for (const l of rejectionListeners) process.on('unhandledRejection', l);
    exitSpy.mockRestore();
    stdoutSpy.mockRestore();
    process.argv = argv;
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
    if (unexpected.length > 0) throw new Error(`unexpected unhandled rejection during boot: ${String(unexpected[0])}`);
  };

  vi.resetModules();
  void import('../../src/main.js');

  return {
    ...paths,
    mcpUrl: `http://127.0.0.1:${mcpPort}/mcp`,
    adminUrl: `http://127.0.0.1:${adminPort}`,
    exited,
    output,
    signal(name) {
      for (const l of addedListeners(name, before.get(name) ?? [])) l(name);
    },
    async shutdown() {
      for (const l of addedListeners('SIGTERM', before.get('SIGTERM') ?? [])) l('SIGTERM');
      return await exited;
    },
    cleanup,
  };
}

/** Poll the admin health route until the gateway answers, or reject if it exited first. */
export async function waitReady(booted: Booted, timeoutMs = 12_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let exitCode: number | undefined;
  void booted.exited.then((code) => { exitCode = code; });
  while (Date.now() < deadline) {
    if (exitCode !== undefined) throw new Error(`gateway exited with code ${exitCode} before becoming ready`);
    try {
      const [admin, mcp] = await Promise.all([
        fetch(`${booted.adminUrl}/api/v1/health`),
        fetch(booted.mcpUrl, { method: 'GET' }),
      ]);
      if (admin.ok && mcp.status > 0) return;
    } catch {
      // not listening yet
    }
    await sleep(50);
  }
  throw new Error('gateway did not become ready in time');
}
