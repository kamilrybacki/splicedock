import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { patientFetch } from '../../../src/services/tools/adapters/http/patience.js';
import { callHttpTool } from '../../../src/services/tools/adapters/http/driver.js';
import type { HttpToolConfig } from '../../../src/config/types.js';
import { unusedBroker } from '../../helpers/broker.js';

type Options = Record<string, unknown>;
type Dispatch = (options: Options, handler: unknown) => boolean;
interface Pool { compose(wrap: (dispatch: Dispatch) => Dispatch): Pool }

const POOL = Symbol.for('undici.globalDispatcher.1');
const globals = globalThis as unknown as Record<symbol, Pool | undefined>;

describe('an HTTP tool with a long timeout_ms', () => {
  let server: Server;
  let pool: Pool | undefined;
  let limits: unknown[];
  let config: HttpToolConfig;

  beforeEach(async () => {
    server = createServer((_req, res) => { res.end('done'); });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    config = { type: 'http', name: 'x', namespace: 't', description: 'x', method: 'GET', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, params: [], auth: { type: 'none' } };
    void globalThis.Headers; // creates the pool
    pool = globals[POOL];
    limits = [];
    globals[POOL] = pool!.compose((dispatch) => (options, handler) => {
      limits.push([options.headersTimeout, options.bodyTimeout]);
      return dispatch(options, handler);
    });
  });
  afterEach(async () => {
    globals[POOL] = pool;
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
  });

  it('is not cut off by the five minutes that fetch waits', async () => {
    expect((await callHttpTool({ ...config, timeout_ms: 1_200_000 }, {}, unusedBroker())).content[0]!.text).toBe('done');
    expect((await callHttpTool(config, {}, unusedBroker())).content[0]!.text).toBe('done');
    expect(limits).toEqual([[0, 0], [undefined, undefined]]);
  });

  it('still works when Node keeps its pool elsewhere', async () => {
    globals[POOL] = undefined;
    expect(patientFetch(1_200_000)).toEqual({});
  });
});
