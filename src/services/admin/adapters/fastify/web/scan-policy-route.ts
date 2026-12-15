// PUT /admin/dockwatch/scan-policy and POST …/reset — edit the skill-scan policy without a redeploy.
// The whole policy is one JSON document, validated by the port (strict schema, ReDoS probe, URL checks).
// Rule text and prompts are operator data: they are never logged and never echoed in an error.
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { logger } from '../../../../../common/logger.js';
import { ADMIN_SESSION_COOKIE, CSRF_HEADER } from '../auth.js';
import { readCookie, requireSession } from './session.js';
import type { buildSessionCtx } from './session.js';
import type { ScanPolicyWebPort } from './types.js';

type SessionCtx = ReturnType<typeof buildSessionCtx>;

const BODY_LIMIT = 256 * 1024;

const fail = (reply: FastifyReply, code: number, key: string, message: string, details?: readonly string[]) =>
  reply.code(code).send({ ok: false, error: { code: key, message, ...(details ? { details } : {}) } });

function guard(authCtx: SessionCtx) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireSession(req, reply, authCtx)) return reply;
    if (!req.headers[CSRF_HEADER]) return reply.code(403).send({ error: { code: 'csrf', message: 'Missing CSRF header' } });
    return undefined;
  };
}

/** Parse/size errors: fixed text only, never the framework message (it can quote the body). */
function safeError(error: FastifyError, _req: FastifyRequest, reply: FastifyReply) {
  const tooLarge = error.statusCode === 413;
  return fail(reply, tooLarge ? 413 : 400, tooLarge ? 'too_large' : 'bad_request', tooLarge ? 'Policy is too large' : 'Expected a JSON policy document');
}

const actorOf = (req: FastifyRequest, authCtx: SessionCtx): string => {
  const cookieToken = readCookie(req, ADMIN_SESSION_COOKIE);
  return (cookieToken ? authCtx.tokens.identify(cookieToken) : null) ?? 'authelia';
};

const countOf = (body: unknown, key: string): number => {
  const v = typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[key] : undefined;
  return Array.isArray(v) ? v.length : 0;
};

export function registerScanPolicyRoutes(app: FastifyInstance, authCtx: SessionCtx, port: ScanPolicyWebPort): void {
  const base = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, onRequest: guard(authCtx), errorHandler: safeError };

  app.put('/admin/dockwatch/scan-policy', { ...base, bodyLimit: BODY_LIMIT }, async (req, reply) => {
    const actor = actorOf(req, authCtx);
    try {
      const result = await port.save(req.body, actor);
      if (!result.ok) return fail(reply, 422, 'invalid_policy', 'The policy was refused', result.errors);
      logger.info('Skill scan policy saved', {
        actor, custom: countOf(req.body, 'custom'), exemptions: countOf(req.body, 'exemptions'),
      });
      return reply.send({ ok: true });
    } catch {
      logger.error('Skill scan policy save failed', { actor });
      return fail(reply, 500, 'policy_failed', 'Could not save the policy');
    }
  });

  app.post('/admin/dockwatch/scan-policy/reset', base, async (req, reply) => {
    const actor = actorOf(req, authCtx);
    try {
      await port.reset(actor);
      logger.info('Skill scan policy reset', { actor });
      return reply.send({ ok: true });
    } catch {
      logger.error('Skill scan policy reset failed', { actor });
      return fail(reply, 500, 'policy_failed', 'Could not reset the policy');
    }
  });
}
