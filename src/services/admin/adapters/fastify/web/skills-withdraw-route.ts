// POST /admin/skills/withdraw — recoverable withdraw (moved to the root's `.trash`).
// The skills service is never imported here: it arrives as the structural
// `SkillsWithdrawPort` supplied by main.ts. Session + CSRF + rate limit + audit log.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { logger } from '../../../../../common/logger.js';
import { ADMIN_SESSION_COOKIE, CSRF_HEADER } from '../auth.js';
import { readCookie, requireSession } from './session.js';
import type { buildSessionCtx } from './session.js';
import type { SkillsWithdrawPort, WebUiOptions } from './types.js';

type SessionCtx = ReturnType<typeof buildSessionCtx>;

const MAX_NAME_CHARS = 256;

// Strict on purpose: only a name; a client-supplied directory (or any stray key) is a 400.
const withdrawBodySchema = z.object({
  name: z.string().min(1).max(MAX_NAME_CHARS),
}).strict();

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function registerSkillsWithdrawRoute(
  app: FastifyInstance,
  opts: WebUiOptions,
  authCtx: SessionCtx,
  port: SkillsWithdrawPort,
): void {
  app.post(
    '/admin/skills/withdraw',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      onRequest: async (req, reply) => {
        if (!requireSession(req, reply, authCtx)) return reply;
        if (!req.headers[CSRF_HEADER]) {
          return reply.code(403).send({ error: { code: 'csrf', message: 'Missing CSRF header' } });
        }
        return undefined;
      },
    },
    async (req, reply) => {
      const parsed = withdrawBodySchema.safeParse(req.body);
      if (!parsed.success) {
        reply.code(400).send({ ok: false, error: { code: 'invalid_request', message: 'Invalid withdraw request' } });
        return;
      }
      const { name } = parsed.data;
      const cookieToken = readCookie(req, ADMIN_SESSION_COOKIE);
      const actor = (cookieToken ? authCtx.tokens.identify(cookieToken) : null) ?? 'authelia';
      logger.info('Skills withdraw requested', { actor, name });
      let outcome;
      try {
        outcome = await port.withdraw(name);
      } catch (error) {
        logger.error('Skills withdraw failed', { actor, name, error: describe(error) });
        reply.code(500).send({ ok: false, error: { code: 'withdraw_failed', message: 'Skill withdraw failed' } });
        return;
      }
      if (!outcome.ok) {
        const { status, code, message } = outcome;
        reply.code(status).send({ ok: false, error: { code, message } });
        return;
      }
      logger.info('Skills withdraw completed', { actor, name: outcome.name, trashEntry: outcome.trashEntry, state: outcome.state });
      try {
        await opts.invalidation?.publish('skills');
      } catch (error) {
        logger.warn('Skills withdraw: invalidation publish failed', { error: describe(error) });
      }
      reply.send(outcome);
    },
  );
}
