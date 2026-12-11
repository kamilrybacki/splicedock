// POST /admin/skills/upload — admin side of the skills upload. The skills service is
// never imported here: it arrives as the structural `SkillsUploadPort` supplied by main.ts.
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { logger } from '../../../../../common/logger.js';
import { ADMIN_SESSION_COOKIE, CSRF_HEADER } from '../auth.js';
import { readCookie, requireSession } from './session.js';
import type { buildSessionCtx } from './session.js';
import type { SkillsUploadBody, SkillsUploadPort, WebUiOptions } from './types.js';

type SessionCtx = ReturnType<typeof buildSessionCtx>;

const MAX_PATH_CHARS = 512;
const MAX_NAME_CHARS = 256;

// Strict on purpose: a client-supplied `mode` (or any other stray key) is a 400.
const uploadBodySchema = z.object({
  name: z.string().min(1).max(MAX_NAME_CHARS),
  replace: z.boolean().default(false),
  files: z.array(z.object({
    path: z.string().min(1).max(MAX_PATH_CHARS),
    b64: z.string(),
  }).strict()),
}).strict();

/** sha256 over the submitted bundle (sorted path/content pairs) — the audit-time digest. */
export function bundleDigest(files: ReadonlyArray<{ path: string; b64: string }>): string {
  const hash = createHash('sha256');
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  // Incremental updates: no per-file (let alone whole-bundle) concatenated string.
  for (const file of sorted) {
    hash.update(file.path);
    hash.update('\0');
    hash.update(file.b64);
    hash.update('\n');
  }
  return `sha256:${hash.digest('hex')}`;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function registerSkillsUploadRoute(
  app: FastifyInstance,
  opts: WebUiOptions,
  authCtx: SessionCtx,
  port: SkillsUploadPort,
): void {
  app.post(
    '/admin/skills/upload',
    {
      bodyLimit: port.bodyLimit,
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      // Session + CSRF run before the (large) body is parsed, so an unauthenticated
      // caller cannot make the server buffer up to bodyLimit bytes.
      onRequest: async (req, reply) => {
        if (!requireSession(req, reply, authCtx)) return reply;
        if (!req.headers[CSRF_HEADER]) {
          return reply.code(403).send({ error: { code: 'csrf', message: 'Missing CSRF header' } });
        }
        return undefined;
      },
    },
    async (req, reply) => {
      const parsed = uploadBodySchema.safeParse(req.body);
      if (!parsed.success) {
        reply.code(400).send({ ok: false, error: { code: 'invalid_request', message: 'Invalid upload request' } });
        return;
      }
      const body: SkillsUploadBody = parsed.data;
      const cookieToken = readCookie(req, ADMIN_SESSION_COOKIE);
      const actor = (cookieToken ? authCtx.tokens.identify(cookieToken) : null) ?? 'authelia';
      logger.info('Skills upload requested', {
        actor,
        name: body.name,
        digest: bundleDigest(body.files),
        replace: body.replace,
      });
      let outcome;
      try {
        outcome = await port.upload(body);
      } catch (error) {
        logger.error('Skills upload failed', { actor, name: body.name, error: describe(error) });
        reply.code(500).send({ ok: false, error: { code: 'upload_failed', message: 'Skill upload failed' } });
        return;
      }
      if (!outcome.ok) {
        const { status, code, message, findings } = outcome;
        reply.code(status).send({ ok: false, error: findings ? { code, message, findings } : { code, message } });
        return;
      }
      logger.info('Skills upload completed', { actor, name: outcome.name, digest: outcome.digest, state: outcome.state });
      try {
        await opts.invalidation?.publish('skills');
      } catch (error) {
        logger.warn('Skills upload: invalidation publish failed', { error: describe(error) });
      }
      reply.send(outcome);
    },
  );
}
