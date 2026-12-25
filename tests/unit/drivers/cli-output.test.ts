import { describe, expect, it } from 'vitest';
import { callCliPassthrough } from '../../../src/services/tools/adapters/cli/passthrough.js';
import { callCliTool } from '../../../src/services/tools/adapters/cli/static.js';
import type { CliPassthroughToolConfig, CliToolConfig } from '../../../src/config/types.js';
import { unusedBroker } from '../../helpers/broker.js';
import { textOf } from '../../helpers/content.js';

/** Prints one byte and then two-byte characters, so that chunks end in the middle of one. */
const SCRIPT = `process.stdout.write('a' + 'ą'.repeat(Number(process.argv[1])))`;

const fixed: CliToolConfig = {
  type: 'cli', name: 'print', namespace: 't', description: 'x', command: 'node', args: ['-e', SCRIPT, '{n}'],
  params: [{ name: 'n', in: 'query', required: true }], timeout_ms: 20_000, env: [], auth: 'none',
};
const passthrough: CliPassthroughToolConfig = { type: 'cli_passthrough', name: 'node', description: 'x', command: 'node', env: [], timeout_ms: 20_000 } as never;

describe.each([
  ['cli', (n: number) => callCliTool(fixed, { n: String(n) }, ['node'])],
  ['cli_passthrough', (n: number) => callCliPassthrough(passthrough, 'run', { args: ['-e', SCRIPT, String(n)] }, ['node'], unusedBroker())],
])('the output of a %s tool', (_driver, print) => {
  it('keeps characters that are split between two chunks', async () => {
    expect(textOf(await print(200_000) as never) === 'a' + 'ą'.repeat(200_000)).toBe(true);
  });

  it('says so when it is cut', async () => {
    const result = await print(6_000_000);
    expect(result.isError).toBeFalsy();
    expect(textOf(result as never).slice(-60)).toMatch(/^ą+\n\[Cut here: the command printed more than 10 MiB\.\]$/);
  });
});
