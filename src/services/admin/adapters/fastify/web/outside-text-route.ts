// POST /admin/dockwatch/outside-text — what a person says about an MCP server: which of its tools change something, and whether it
// returns text that others have written (ADR 0024). Session + CSRF + rate limit + actor audit log.
import type { FastifyInstance } from 'fastify';
import { logger } from '../../../../../common/logger.js';
import { ADMIN_SESSION_COOKIE, CSRF_HEADER } from '../auth.js';
import { ANSWER_REFUSALS, answersBody, INVALID_ANSWERS, toAnswers, type OutsideTextPort } from '../routes/outside-text.js';
import { readCookie, requireSession } from './session.js';
import type { buildSessionCtx } from './session.js';

export function registerOutsideTextRoute(app: FastifyInstance, authCtx: ReturnType<typeof buildSessionCtx>, port: OutsideTextPort): void {
  app.post(
    '/admin/dockwatch/outside-text',
    {
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
      onRequest: async (req, reply) => {
        if (!requireSession(req, reply, authCtx)) return reply;
        if (!req.headers[CSRF_HEADER]) return reply.code(403).send({ error: { code: 'csrf', message: 'Missing CSRF header' } });
        return undefined;
      },
    },
    async (req, reply) => {
      const body = answersBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ ok: false, error: { code: 'bad_request', message: INVALID_ANSWERS } });
      const cookieToken = readCookie(req, ADMIN_SESSION_COOKIE);
      const actor = (cookieToken ? authCtx.tokens.identify(cookieToken) : null) ?? 'authelia';
      const subject = body.data.subject_key;
      try {
        const outcome = await port.answer(toAnswers(body.data, actor));
        if (outcome !== 'saved') {
          const { status, message } = ANSWER_REFUSALS[outcome];
          return reply.code(status).send({ ok: false, error: { code: outcome, message } });
        }
        logger.info('MCP server tools confirmed', { actor, subject, changing: body.data.changing?.length, outside_text: body.data.outside_text });
        return reply.send({ ok: true });
      } catch (error) {
        logger.error('MCP server tools not saved', { actor, subject, error: error instanceof Error ? error.message : String(error) });
        return reply.code(500).send({ ok: false, error: { code: 'save_failed', message: 'Could not save the answers.' } });
      }
    },
  );
}
