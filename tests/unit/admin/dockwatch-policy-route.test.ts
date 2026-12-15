import { describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { ADMIN_SESSION_COOKIE } from '../../../src/services/admin/adapters/fastify/auth.js';
import { registerWebUiRoutes } from '../../../src/services/admin/adapters/fastify/web.js';
import type { DockwatchPolicyPorts, WebUiOptions } from '../../../src/services/admin/adapters/fastify/web/types.js';

const token = 'example-admin-fixture';
const cookie = `${ADMIN_SESSION_COOKIE}=${token}`;
const csrf = { cookie, 'x-splicedock-csrf': '1' };

describe('Dockwatch runtime policy API', () => {
  it.each(['mcp-policy', 'codemode-policy'])('%s reads and writes with the existing admin session and CSRF', async endpoint => {
    const app = Fastify();
    const save = vi.fn(async () => ({ ok: true as const }));
    const settings = { policy: { version: 1 as const }, limits: {}, updatedAt: 123, updatedBy: 'op' };
    const ports: DockwatchPolicyPorts = {
      mcp: { save, get: async () => ({ ...settings, builtins: [] }) },
      codeMode: { save, get: async () => settings },
    };
    registerWebUiRoutes(app, { expectedToken: token, dockwatchPolicies: ports } as unknown as WebUiOptions);
    const url = `/admin/dockwatch/${endpoint}`;
    try {
      expect((await app.inject({ url })).statusCode).toBe(302);
      const get = await app.inject({ url, headers: { cookie } });
      expect(get.json()).toMatchObject(settings);
      expect(get.json()).not.toHaveProperty('apiKey');
      expect((await app.inject({ method: 'PUT', url, headers: { cookie }, payload: {} })).statusCode).toBe(403);
      expect(save).not.toHaveBeenCalled();
      expect((await app.inject({ method: 'PUT', url, headers: csrf, payload: {} })).json()).toEqual({ ok: true });
      expect(save).toHaveBeenCalledWith({}, expect.any(String));
    } finally {
      await app.close();
    }
  });
});
