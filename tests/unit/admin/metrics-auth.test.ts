import { describe, it, expect, afterEach } from 'vitest';
import { createAdminServer } from '../../../src/services/admin/adapters/fastify/server.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import { ToolService } from '../../../src/services/tools/base.js';
import { ProfileService } from '../../../src/services/profiles/base.js';
import { createPrometheusMetrics } from '../../../src/services/metrics/adapters/prometheus/index.js';
import { splicedockConfig } from '../../helpers/config.js';

type Admin = Awaited<ReturnType<typeof createAdminServer>>;
let app: Admin | undefined;

async function build(metricsToken?: string, adminToken = 'admin-test-token'): Promise<Admin> {
  process.env['SPLICEDOCK_ADMIN_TOKEN'] = adminToken;
  if (metricsToken === undefined) delete process.env['SPLICEDOCK_METRICS_TOKEN'];
  else process.env['SPLICEDOCK_METRICS_TOKEN'] = metricsToken;
  const tr = new ToolRegistry();
  const pr = new ProfileRegistry();
  const config = splicedockConfig({
    server: {
      admin_token_env: 'SPLICEDOCK_ADMIN_TOKEN',
      metrics_token_env: 'SPLICEDOCK_METRICS_TOKEN', cli_whitelist: [], require_profile_token: false,
    },
    profiles: {}, tools: [],
  });
  app = await createAdminServer(tr, pr, new ToolService(tr), new ProfileService(pr, tr), new Map(), config, createPrometheusMetrics());
  return app;
}

afterEach(async () => {
  await app?.close();
  app = undefined;
  delete process.env['SPLICEDOCK_METRICS_TOKEN'];
  delete process.env['SPLICEDOCK_ADMIN_TOKEN'];
});

describe('GET /metrics auth', () => {
  it('is unauthenticated when no metrics token is configured', async () => {
    const a = await build();
    expect((await a.inject({ method: 'GET', url: '/metrics' })).statusCode).toBe(200);
  });

  it('requires a bearer when a metrics token is configured', async () => {
    const a = await build('scrape-secret');
    expect((await a.inject({ method: 'GET', url: '/metrics' })).statusCode).toBe(401);
  });

  it('rejects a wrong token, including one of a different length', async () => {
    const a = await build('scrape-secret');
    for (const t of ['scrape-secreX', 'short', 'scrape-secret-and-more']) {
      const res = await a.inject({ method: 'GET', url: '/metrics', headers: { authorization: `Bearer ${t}` } });
      expect(res.statusCode).toBe(401);
    }
  });

  it('accepts the right token', async () => {
    const a = await build('scrape-secret');
    const res = await a.inject({ method: 'GET', url: '/metrics', headers: { authorization: 'Bearer scrape-secret' } });
    expect(res.statusCode).toBe(200);
  });

  it('drops the line break at the end of a token that came from a file', async () => {
    const a = await build('scrape-secret\n', 'admin-test-token\r\n');
    const get = (url: string, token: string) => a.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
    expect((await get('/metrics', 'scrape-secret')).statusCode).toBe(200);
    expect((await get('/api/v1/profiles', 'admin-test-token')).statusCode).toBe(200);
    expect((await get('/api/v1/profiles', 'scrape-secret')).statusCode).toBe(401);
  });

  it('does not accept the admin token on /metrics when a metrics token is set', async () => {
    const a = await build('scrape-secret');
    const res = await a.inject({ method: 'GET', url: '/metrics', headers: { authorization: 'Bearer admin-test-token' } });
    expect(res.statusCode).toBe(401);
  });
});
