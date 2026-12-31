import type { ToolResult } from '../../../../contracts/outbound/tool-result.js';
import type { OperationExchange } from '../../../../contracts/outbound/operation/exchange.js';
import type { OnSend } from '../../../../contracts/outbound/on-send.js';
import { spawn } from 'node:child_process';
import type { CliToolConfig } from '../../../../config/types.js';
import { given } from '../../../../common/env.js';
import { onlyReads } from '../../../policy/classify/index.js';
import { commandBasename } from '../../../policy/cli/profiles/index.js';
import { paramError } from '../../params.js';
import { cliProfileOf } from './passthrough.js';
import { findTooLong, tooLongMessage } from './argument-size.js';
import { collectOutput, CUT_NOTE, type CliOutput } from './output.js';
import type { McpCallResult } from '../../../../contracts/internal/mcp/result.js';
export type { McpCallResult } from '../../../../contracts/internal/mcp/result.js';

/** The arguments of the command, or why none can start with them. */
function prepare(config: CliToolConfig, args: Record<string, string>): { argv: string[] } | { error: string } {
  const error = paramError(config.params, args, () => true);
  if (error !== undefined) return { error };
  const argv = config.args.map(arg => substituteArg(arg, args, config.params));
  const long = findTooLong(argv);
  return long < 0 ? { argv } : { error: tooLongMessage(`'${config.args[long]}'`) };
}

/** Whether the command changes something, as far as its definition and the table of commands say. */
export function commandChanges(config: CliToolConfig, args: Record<string, string>): boolean {
  if (config.read_only !== undefined) return !config.read_only;
  return !onlyReads(commandBasename(config.command), config.args.map(arg => substituteArg(arg, args, config.params)), cliProfileOf(config.command));
}

/** Why no command can start with these arguments. */
export function cliProblem(config: CliToolConfig, args: Record<string, string>): string | undefined {
  const prepared = prepare(config, args);
  return 'error' in prepared ? prepared.error : undefined;
}

export async function callCliTool(
  config: CliToolConfig,
  args: Record<string, string>,
  whitelist: string[],
  exchange?: OperationExchange,
  signal?: AbortSignal,
  onSend?: OnSend,
): Promise<ToolResult> {
  if (!whitelist.includes(config.command)) {
    return { content: [{ type: 'text', text: `Command '${config.command}' is not in whitelist` }], isError: true };
  }
  const prepared = prepare(config, args);
  if ('error' in prepared) return { content: [{ type: 'text', text: prepared.error }], isError: true };
  const { argv } = prepared;
  const cwd = exchange ? process.cwd() : undefined;
  const invoke = async (): Promise<McpCallResult> => {
    signal?.throwIfAborted();
    const env = buildRestrictedEnv(config.env);
    try {
      const { stdout, stderr, exitCode } = await runProcess(config.command, argv, env, config.timeout_ms, cwd, onSend);
      if (exitCode !== 0) return { content: [{ type: 'text', text: `Exit ${exitCode}: ${stderr || stdout}` }], isError: true };
      return { content: [{ type: 'text', text: stdout || stderr }] };
    } catch (err) {
      return { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true };
    }
  };
  return exchange
    ? exchange({ driver: 'cli', command: config.command, argv, cwd: cwd! }, async () => await invoke() as ToolResult)
    : await invoke() as ToolResult;
}

/** Fills in declared parameters only. Other braces belong to the command: `awk '{print}'`, `stash@{0}`. */
function substituteArg(template: string, args: Record<string, string>, params: CliToolConfig['params']): string {
  return template.replace(/\{([^{}]+)\}/g, (text, name) => {
    const param = params.find(p => p.name === name);
    // No shell escaping needed — spawn uses shell: false, so values are passed directly.
    return param ? args[param.name] ?? param.default ?? '' : text;
  });
}

function buildRestrictedEnv(declaredVars: string[]): NodeJS.ProcessEnv {
  // Forward PATH (with SPLICEDOCK_BIN prepended) and HOME so bare command names resolve and
  // tools that read user config work. Matches cli-passthrough-wrapper for consistency.
  const binDir = given(process.env['SPLICEDOCK_BIN']) ?? '/var/splicedock/bin';
  const basePath = process.env['PATH'] ?? '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
  const env: NodeJS.ProcessEnv = {
    PATH: `${binDir}:${basePath}`,
    HOME: process.env['HOME'] ?? '/tmp',
  };
  for (const varName of declaredVars) {
    if (process.env[varName] !== undefined) env[varName] = process.env[varName];
  }
  return env;
}

function runProcess(command: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number, cwd?: string, onSend?: OnSend): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, cwd, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    child.once('spawn', () => { onSend?.().catch(() => undefined); }); // The caller awaits the same promise.
    const [stdout, stderr] = [collectOutput(child.stdout), collectOutput(child.stderr)];
    const read = ({ text, truncated }: CliOutput): string => (truncated ? text + CUT_NOTE : text);
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`CLI command '${command}' timed out after ${timeoutMs}ms`)); }, timeoutMs);
    child.on('close', (code) => { clearTimeout(timer); resolve({ stdout: read(stdout()), stderr: read(stderr()), exitCode: code ?? 1 }); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
  });
}
