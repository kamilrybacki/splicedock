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

export const BODY_LIMIT = 256 * 1024;

export const failPolicyRequest = (reply: FastifyReply, code: number, key: string, message: string, details?: readonly string[]) =>
  reply.code(code).send({ ok: false, error: { code: key, message, ...(details ? { details } : {}) } });

export function policyWriteGuard(authCtx: SessionCtx) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireSession(req, reply, authCtx)) return reply;
    if (!req.headers[CSRF_HEADER]) return reply.code(403).send({ error: { code: 'csrf', message: 'Missing CSRF header' } });
    return undefined;
  };
}

/** Parse/size errors: fixed text only, never the framework message (it can quote the body). */
/** For a body that is no policy document. Anything else, such as too many requests, is answered as everywhere. */
export function safePolicyError(error: FastifyError, _req: FastifyRequest, reply: FastifyReply) {
  const tooLarge = error.statusCode === 413;
  if (!tooLarge && error.statusCode !== 400 && error.statusCode !== 415) return reply.send(error);
  return failPolicyRequest(reply, tooLarge ? 413 : 400, tooLarge ? 'too_large' : 'bad_request', tooLarge ? 'Policy is too large' : 'Expected a JSON policy document');
}

export const policyActor = (req: FastifyRequest, authCtx: SessionCtx): string => {
  const cookieToken = readCookie(req, ADMIN_SESSION_COOKIE);
  return (cookieToken ? authCtx.tokens.identify(cookieToken) : null) ?? 'authelia';
};

const countOf = (body: unknown, key: string): number => {
  const v = typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[key] : undefined;
  return Array.isArray(v) ? v.length : 0;
};

export function registerScanPolicyRoutes(app: FastifyInstance, authCtx: SessionCtx, port: ScanPolicyWebPort): void {
  const base = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, onRequest: policyWriteGuard(authCtx), errorHandler: safePolicyError };

  app.get('/admin/dockwatch/scan-policy', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    try {
      return reply.send(await port.get());
    } catch {
      return failPolicyRequest(reply, 500, 'policy_failed', 'Could not load the policy');
    }
  });

  app.put('/admin/dockwatch/scan-policy', { ...base, bodyLimit: BODY_LIMIT }, async (req, reply) => {
    const actor = policyActor(req, authCtx);
    try {
      const result = await port.save(req.body, actor);
      if (!result.ok) return failPolicyRequest(reply, 422, 'invalid_policy', 'The policy was refused', result.errors);
      logger.info('Skill scan policy saved', {
        actor, custom: countOf(req.body, 'custom'), exemptions: countOf(req.body, 'exemptions'),
      });
      return reply.send({ ok: true });
    } catch {
      logger.error('Skill scan policy save failed', { actor });
      return failPolicyRequest(reply, 500, 'policy_failed', 'Could not save the policy');
    }
  });

  app.post('/admin/dockwatch/scan-policy/reset', base, async (req, reply) => {
    const actor = policyActor(req, authCtx);
    try {
      await port.reset(actor);
      logger.info('Skill scan policy reset', { actor });
      return reply.send({ ok: true });
    } catch {
      logger.error('Skill scan policy reset failed', { actor });
      return failPolicyRequest(reply, 500, 'policy_failed', 'Could not reset the policy');
    }
  });
}
