import { describe, it, expect, vi } from 'vitest';
import { callCliTool } from '../../../src/services/tools/adapters/cli/static.js';
import type { CliToolConfig } from '../../../src/config/types.js';
import { textOf } from '../../helpers/content.js';

function makeConfig(overrides: Partial<CliToolConfig> = {}): CliToolConfig {
  return {
    type: 'cli',
    name: 'test_cmd',
    namespace: 'test',
    description: 'Test CLI tool',
    command: 'echo',
    args: ['hello'],
    params: [],
    timeout_ms: 5000,
    env: [],
    auth: 'none',
    ...overrides,
  };
}

describe('callCliTool', () => {
  it('looks for commands in the default folder first when SPLICEDOCK_BIN is empty', async () => {
    vi.stubEnv('SPLICEDOCK_BIN', '');
    const result = await callCliTool(makeConfig({ command: 'printenv', args: ['PATH'] }), {}, ['printenv']).finally(() => vi.unstubAllEnvs());
    expect(textOf(result).split(':')[0]).toBe('/var/splicedock/bin');
  });

  it('runs a whitelisted command and returns stdout', async () => {
    const result = await callCliTool(makeConfig({ args: ['hello world'] }), {}, ['echo']);
    expect(result.isError).toBeUndefined();
    expect(textOf(result).trim()).toBe('hello world');
  });

  it('rejects a non-whitelisted command', async () => {
    const result = await callCliTool(makeConfig({ command: 'rm' }), {}, ['echo', 'ls']);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("not in whitelist");
  });

  it('puts a number into the command, and refuses text that is not one', async () => {
    const config = makeConfig({
      args: ['-n', '{lines}'],
      params: [{ name: 'lines', in: 'query', required: true, format: 'number' }],
    });
    expect(textOf(await callCliTool(config, { lines: '5' }, ['echo']))).toBe('5');
    expect(await callCliTool(config, { lines: '--help' }, ['echo']))
      .toEqual({ content: [{ type: 'text', text: "Parameter 'lines' must be a number" }], isError: true });
  });

  it('does not run a command without a required parameter', async () => {
    const config = makeConfig({ args: ['/data/{dir}'], params: [{ name: 'dir', in: 'query', required: true }] });
    for (const args of [{}, { dir: '' }] as Record<string, string>[]) {
      expect(await callCliTool(config, args, ['echo']))
        .toEqual({ content: [{ type: 'text', text: "Missing required parameter 'dir'" }], isError: true });
    }
  });

  it('says which argument is too long for the system', async () => {
    const config = makeConfig({ args: ['--text={text}'], params: [{ name: 'text', in: 'query', required: true }] });
    expect(textOf(await callCliTool(config, { text: 'x'.repeat(131_064) }, ['echo']))).toHaveLength(131_072);
    expect(await callCliTool(config, { text: 'x'.repeat(131_065) }, ['echo'])).toMatchObject({
      isError: true, content: [{ text: "'--text={text}' has more than 131071 bytes. The system starts no command with it" }],
    });
  });

  it('fills in declared parameters only', async () => {
    const config = makeConfig({
      args: ['{print}', 'stash@{0}', '--n={max-count}', '{left}'],
      params: [{ name: 'max-count', in: 'query', required: true }, { name: 'left', in: 'query', required: false }],
    });
    const result = await callCliTool(config, { 'max-count': '5', print: 'from the caller', '0': 'from the caller' }, ['echo']);
    expect(textOf(result)).toBe('{print} stash@{0} --n=5 \n');
  });

  it('returns isError on non-zero exit code', async () => {
    const result = await callCliTool(
      makeConfig({ command: 'sh', args: ['-c', 'exit 1'] }),
      {},
      ['sh'],
    );
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Exit 1');
  });

  it('substitutes args from input parameters', async () => {
    const config = makeConfig({
      command: 'echo',
      args: ['{message}'],
      params: [{ name: 'message', in: 'query', required: true }],
    });
    const result = await callCliTool(config, { message: 'hello' }, ['echo']);
    expect(result.isError).toBeUndefined();
    expect(textOf(result).trim()).toBe('hello');
  });

  it('prevents shell injection — semicolons in args are literal, not executed', async () => {
    const config = makeConfig({
      command: 'echo',
      args: ['{input}'],
      params: [{ name: 'input', in: 'query', required: true }],
    });
    // The injected content should appear literally in the output, not be executed
    const result = await callCliTool(config, { input: 'safe; echo INJECTED' }, ['echo']);
    expect(result.isError).toBeUndefined();
    // Since shell=false, the entire string including semicolons is passed as a single arg
    const text = textOf(result);
    // The output should contain the literal string — not execute the injected command
    expect(text).toContain('safe');
    // It should NOT produce a separate 'INJECTED' line from shell execution
    expect(text.trim().split('\n')).toHaveLength(1);
  });

  it('only exposes declared env vars to the process', async () => {
    process.env.ALLOWED_VAR = 'allowed-value';
    process.env.SECRET_VAR = 'should-not-appear';

    const config = makeConfig({
      command: 'sh',
      args: ['-c', 'echo "${ALLOWED_VAR:-not-set}:${SECRET_VAR:-not-set}"'],
      env: ['ALLOWED_VAR'],
    });
    const result = await callCliTool(config, {}, ['sh']);
    // ALLOWED_VAR should be available, SECRET_VAR should not
    expect(textOf(result).trim()).toBe('allowed-value:not-set');

    delete process.env.ALLOWED_VAR;
    delete process.env.SECRET_VAR;
  });

  it('returns isError on timeout', async () => {
    const config = makeConfig({
      command: 'sh',
      args: ['-c', 'sleep 10'],
      timeout_ms: 100,
    });
    const result = await callCliTool(config, {}, ['sh']);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('timed out');
  });

  it('uses default param value when arg not provided', async () => {
    const config = makeConfig({
      command: 'echo',
      args: ['{greeting}'],
      params: [{ name: 'greeting', in: 'query', required: false, default: 'hi there' }],
    });
    const result = await callCliTool(config, {}, ['echo']);
    expect(textOf(result).trim()).toBe('hi there');
  });
});
