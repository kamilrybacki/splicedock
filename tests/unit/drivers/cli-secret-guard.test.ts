import { expect, it, vi } from 'vitest';
import { callCliPassthrough } from '../../../src/services/tools/adapters/cli/passthrough.js';
import { unusedBroker } from '../../helpers/broker.js';
import { cliPassthroughTool } from '../../helpers/config.js';
it('refuses spawn rather than using a previously injected credential', async () => {
  vi.stubEnv('T8_STALE', 'stale-test-fixture');
  const config = cliPassthroughTool({
    name: 'test', command: '/bin/echo', description: 'test',
    env: [{ name: 'T8_STALE', from: 'env:T8_MISSING' }], timeout_ms: 1000,
  });
  try {
    const result = await callCliPassthrough(config, 'run', { args: ['must-not-execute'] }, ['/bin/echo'], unusedBroker());
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain('vault_unavailable');
    expect(JSON.stringify(result)).not.toContain('stale-test-fixture');
  } finally { vi.unstubAllEnvs(); }
});
