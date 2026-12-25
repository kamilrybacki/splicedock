// PUT/DELETE /admin/config/secrets/:id — set or clear a write-only operator secret (no redeploy).
// The value is never echoed, logged or returned: every failure carries a fixed message, and the
// route has its own error handler because Fastify's default 400 for malformed JSON quotes the body.
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { logger } from '../../../../../common/logger.js';
import { ADMIN_SESSION_COOKIE, CSRF_HEADER } from '../auth.js';
import { readCookie, requireSession } from './session.js';
import type { buildSessionCtx } from './session.js';
import { MIN_SECRET_LEN } from '../../../../../common/secret-limits.js';
import type { FeatureSecretsPort } from './types.js';

type SessionCtx = ReturnType<typeof buildSessionCtx>;

const BODY_LIMIT = 2048;
const bodySchema = z.object({ value: z.string().min(MIN_SECRET_LEN) }).strict();
const paramsSchema = z.object({ id: z.string().min(1).max(64) });

const fail = (reply: FastifyReply, code: number, key: string, message: string) =>
  reply.code(code).send({ ok: false, error: { code: key, message } });

function guard(authCtx: SessionCtx) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireSession(req, reply, authCtx)) return reply;
    if (!req.headers[CSRF_HEADER]) return reply.code(403).send({ error: { code: 'csrf', message: 'Missing CSRF header' } });
    return undefined;
  };
}

/** Parse/size errors: fixed text only, never the framework message (it can quote the body). */
/** For a body that is no secret. Anything else, such as too many requests, is answered as everywhere. */
function safeError(error: FastifyError, _req: FastifyRequest, reply: FastifyReply) {
  if (error.statusCode === 413) return fail(reply, 413, 'too_large', 'Request body too large');
  if (error.statusCode === 400 || error.statusCode === 415) return fail(reply, 400, 'bad_request', 'Expected {"value": string}');
  return reply.send(error);
}

const actorOf = (req: FastifyRequest, authCtx: SessionCtx): string => {
  const cookieToken = readCookie(req, ADMIN_SESSION_COOKIE);
  return (cookieToken ? authCtx.tokens.identify(cookieToken) : null) ?? 'authelia';
};

export function registerSecretRoutes(app: FastifyInstance, authCtx: SessionCtx, port: FeatureSecretsPort): void {
  const base = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, onRequest: guard(authCtx), errorHandler: safeError };

  app.put('/admin/config/secrets/:id', { ...base, bodyLimit: BODY_LIMIT }, async (req, reply) => {
    const params = paramsSchema.safeParse(req.params);
    const body = bodySchema.safeParse(req.body);
    if (!params.success || !body.success) return fail(reply, 400, 'bad_request', 'Expected {"value": string}');
    const actor = actorOf(req, authCtx);
    const id = params.data.id;
    try {
      const result = await port.set(id, body.data.value, actor);
      if (!result.ok) {
        if (result.reason === 'unavailable') return fail(reply, 503, 'secret_unavailable', 'Secrets cannot be stored on this gateway');
        return fail(reply, 400, result.reason === 'unknown' ? 'unknown_secret' : 'invalid_value', result.reason === 'unknown' ? 'Unknown secret' : 'Value must be 4-256 printable characters without spaces');
      }
      logger.info('Secret set', { actor, id });
      return reply.send({ ok: true });
    } catch {
      logger.error('Secret set failed', { actor, id });
      return fail(reply, 500, 'secret_failed', 'Could not save the secret');
    }
  });

  app.delete('/admin/config/secrets/:id', base, async (req, reply) => {
    const params = paramsSchema.safeParse(req.params);
    if (!params.success) return fail(reply, 400, 'bad_request', 'Invalid secret id');
    const actor = actorOf(req, authCtx);
    const id = params.data.id;
    try {
      const result = await port.clear(id, actor);
      if (!result.ok) {
        return result.reason === 'unknown'
          ? fail(reply, 400, 'unknown_secret', 'Unknown secret')
          : fail(reply, 503, 'secret_unavailable', 'Secrets cannot be stored on this gateway');
      }
      logger.info('Secret cleared', { actor, id });
      return reply.send({ ok: true });
    } catch {
      logger.error('Secret clear failed', { actor, id });
      return fail(reply, 500, 'secret_failed', 'Could not clear the secret');
    }
  });
}
