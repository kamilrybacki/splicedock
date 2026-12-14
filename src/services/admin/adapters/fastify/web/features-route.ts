// POST /admin/config/features/:key — flip a runtime feature toggle (no redeploy).
// The runtime-settings service is never imported here: it arrives as the structural
// `FeatureTogglesPort`. Session + CSRF + rate limit + actor audit log.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { logger } from '../../../../../common/logger.js';
import { ADMIN_SESSION_COOKIE, CSRF_HEADER } from '../auth.js';
import { readCookie, requireSession } from './session.js';
import type { buildSessionCtx } from './session.js';
import type { FeatureTogglesPort } from './types.js';

type SessionCtx = ReturnType<typeof buildSessionCtx>;

const bodySchema = z.object({ enabled: z.boolean() }).strict();
const paramsSchema = z.object({ key: z.string().min(1).max(128) });

export function registerFeatureToggleRoute(app: FastifyInstance, authCtx: SessionCtx, port: FeatureTogglesPort): void {
  app.post(
    '/admin/config/features/:key',
    {
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      onRequest: async (req, reply) => {
        if (!requireSession(req, reply, authCtx)) return reply;
        if (!req.headers[CSRF_HEADER]) {
          return reply.code(403).send({ error: { code: 'csrf', message: 'Missing CSRF header' } });
        }
        return undefined;
      },
    },
    async (req, reply) => {
      const params = paramsSchema.safeParse(req.params);
      const body = bodySchema.safeParse(req.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({ ok: false, error: { code: 'bad_request', message: 'Expected {"enabled": boolean}' } });
      }
      const cookieToken = readCookie(req, ADMIN_SESSION_COOKIE);
      const actor = (cookieToken ? authCtx.tokens.identify(cookieToken) : null) ?? 'authelia';
      try {
        const result = await port.set(params.data.key, body.data.enabled, actor);
        if (!result.ok) {
          const unknown = result.reason === 'unknown';
          return reply.code(unknown ? 400 : 503).send({
            ok: false,
            error: unknown
              ? { code: 'unknown_feature', message: 'Unknown feature' }
              : { code: 'feature_unavailable', message: 'Feature is not available on this gateway' },
          });
        }
        logger.info('Feature toggle changed', { actor, key: params.data.key, enabled: body.data.enabled });
        return reply.send({ ok: true, enabled: body.data.enabled });
      } catch (error) {
        logger.error('Feature toggle failed', { actor, key: params.data.key, error: error instanceof Error ? error.message : String(error) });
        return reply.code(500).send({ ok: false, error: { code: 'toggle_failed', message: 'Could not save the setting' } });
      }
    },
  );
}
