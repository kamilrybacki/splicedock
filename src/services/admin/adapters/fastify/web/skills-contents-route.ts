// GET /admin/skills/files and /admin/skills/file — read-only Contents viewer for the
// Skills page. The skills service is never imported here: it arrives as the structural
// `SkillsContentsPort` supplied by main.ts. Session only (no state change, so no CSRF);
// responses are never cached because they carry skill file bodies.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { logger } from '../../../../../common/logger.js';
import { requireSession } from './session.js';
import type { buildSessionCtx } from './session.js';
import type { SkillsContentsPort } from './types.js';

type SessionCtx = ReturnType<typeof buildSessionCtx>;

const MAX_PATH_CHARS = 512;

// Strict on purpose: a stray query key is a 400.
const listQuerySchema = z.object({
  path: z.string().min(1).max(MAX_PATH_CHARS),
}).strict();

const readQuerySchema = z.object({
  path: z.string().min(1).max(MAX_PATH_CHARS),
  file: z.string().min(1).max(MAX_PATH_CHARS),
}).strict();

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function invalid(reply: FastifyReply): void {
  reply.code(400).send({ ok: false, error: { code: 'invalid_request', message: 'Invalid contents request' } });
}

function sendOutcome(
  reply: FastifyReply,
  outcome: { ok: true } | { ok: false; status: number; code: string; message: string },
): void {
  reply.header('cache-control', 'no-store');
  if (!outcome.ok) {
    const { status, code, message } = outcome;
    reply.code(status).send({ ok: false, error: { code, message } });
    return;
  }
  reply.send(outcome);
}

export function registerSkillsContentsRoutes(
  app: FastifyInstance,
  authCtx: SessionCtx,
  port: SkillsContentsPort,
): void {
  const rateLimit = { max: 120, timeWindow: '1 minute' };

  app.get('/admin/skills/files', { config: { rateLimit } }, async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    const parsed = listQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      invalid(reply);
      return;
    }
    try {
      sendOutcome(reply, await port.list(parsed.data.path));
    } catch (error) {
      logger.error('Skills contents list failed', { name: parsed.data.path, error: describe(error) });
      reply.code(500).send({ ok: false, error: { code: 'contents_failed', message: 'Could not read skill contents' } });
    }
  });

  app.get('/admin/skills/file', { config: { rateLimit } }, async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    const parsed = readQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      invalid(reply);
      return;
    }
    try {
      sendOutcome(reply, await port.read(parsed.data.path, parsed.data.file));
    } catch (error) {
      logger.error('Skills contents read failed', { name: parsed.data.path, error: describe(error) });
      reply.code(500).send({ ok: false, error: { code: 'contents_failed', message: 'Could not read skill contents' } });
    }
  });
}
