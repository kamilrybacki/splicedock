// POST /admin/dockwatch/reviews/decide — open an approval for a held MCP subject.
// The review port is structural (admin must not import mcp-guard). Session + CSRF +
// rate limit + actor audit log. The decision itself is confirmed under /admin/approvals.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { logger } from '../../../../../common/logger.js';
import { ADMIN_SESSION_COOKIE, CSRF_HEADER } from '../auth.js';
import { readCookie, requireSession } from './session.js';
import type { buildSessionCtx } from './session.js';
import type { McpReviewWebPort } from './types.js';

type SessionCtx = ReturnType<typeof buildSessionCtx>;

const bodySchema = z
  .object({
    subject_key: z.string().min(1).max(512),
    subject_digest: z.string().min(1).max(256),
    findings_digest: z.string().min(1).max(256),
    decision: z.enum(['approved', 'rejected']),
  })
  .strict();

const FAILURE = {
  'already-decided': { status: 409, message: 'This subject was already decided.' },
  stale: { status: 409, message: 'The subject changed since it was listed. Reload the page.' },
  'not-found': { status: 404, message: 'No such pending review.' },
} as const;

export function registerDockwatchReviewRoute(app: FastifyInstance, authCtx: SessionCtx, port: McpReviewWebPort | undefined): void {
  app.post(
    '/admin/dockwatch/reviews/decide',
    {
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
      onRequest: async (req, reply) => {
        if (!requireSession(req, reply, authCtx)) return reply;
        if (!req.headers[CSRF_HEADER]) {
          return reply.code(403).send({ error: { code: 'csrf', message: 'Missing CSRF header' } });
        }
        return undefined;
      },
    },
    async (req, reply) => {
      if (!port) {
        return reply.code(503).send({ ok: false, error: { code: 'reviews_unavailable', message: 'MCP Guard review queue is not enabled on this gateway.' } });
      }
      const body = bodySchema.safeParse(req.body);
      if (!body.success) {
        return reply.code(400).send({ ok: false, error: { code: 'bad_request', message: 'Expected subject_key, subject_digest, findings_digest and decision.' } });
      }
      const cookieToken = readCookie(req, ADMIN_SESSION_COOKIE);
      const actor = (cookieToken ? authCtx.tokens.identify(cookieToken) : null) ?? 'authelia';
      try {
        const result = await port.decide({
          subjectKey: body.data.subject_key,
          subjectDigest: body.data.subject_digest,
          findingsDigest: body.data.findings_digest,
          status: body.data.decision,
          by: actor,
        });
        if (result.outcome !== 'requested') {
          const f = FAILURE[result.outcome];
          return reply.code(f.status).send({ ok: false, outcome: result.outcome, error: { code: result.outcome, message: f.message } });
        }
        logger.info('MCP review decision requested', { actor, subject: body.data.subject_key, decision: body.data.decision });
        return reply.send({ ok: true, outcome: 'requested', ...(result.approvalId ? { approval_id: result.approvalId } : {}) });
      } catch (error) {
        logger.error('MCP review decision failed', { actor, subject: body.data.subject_key, error: error instanceof Error ? error.message : String(error) });
        return reply.code(500).send({ ok: false, error: { code: 'decide_failed', message: 'Could not request the decision.' } });
      }
    },
  );
}
