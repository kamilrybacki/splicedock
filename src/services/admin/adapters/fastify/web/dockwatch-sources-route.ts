// Custom Dockwatch sources admin API (ADR 0018).
// GET /admin/dockwatch/sources                       -> CustomSourceSummary[]
// GET /admin/dockwatch/sources/:id[?version=n]       -> CustomSourceDetail | 404 not_found
// POST /admin/dockwatch/sources                      -> {ok,id,version} | 422 invalid_definition | 500 sources_failed
// POST /admin/dockwatch/sources/test                 -> the port's test result (200 even for ok:false), 5/min
// POST /admin/dockwatch/sources/dry-run              -> processor/classifier over a pasted sample, 20/min
// POST /admin/dockwatch/sources/:id/activate         -> {version} -> {ok} | 404 not_found
// POST /admin/dockwatch/sources/:id/deactivate       -> {ok}
// PUT  /admin/dockwatch/sources/:id/enabled          -> {enabled} -> {ok}, for a source that ships with the gateway | 404 not_found
// PUT  /admin/dockwatch/sources/:id/mode             -> {mode,confirm?} | 400 bad_request/confirm_required
// Writes need the session + CSRF header and are limited to 10/min. Definition documents and
// test results are operator data: they are never logged and never echoed in an error.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { logger } from '../../../../../common/logger.js';
import { failPolicyRequest, policyActor, policyWriteGuard, safePolicyError } from './scan-policy-route.js';
import { requireSession, type buildSessionCtx } from './session.js';
import type { CustomSourcesPort, SourceModeView } from './types.js';

type SessionCtx = ReturnType<typeof buildSessionCtx>;
type IdParams = { Params: { id: string } };

export const SOURCE_BODY_LIMIT = 64 * 1024;
export const SOURCE_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

const MODES: readonly SourceModeView[] = ['audit', 'review', 'block'];

const writeBase = (auth: SessionCtx) => ({
  config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  onRequest: policyWriteGuard(auth),
  errorHandler: safePolicyError,
});

const bodyOf = (body: unknown): Record<string, unknown> | undefined =>
  typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : undefined;

const invalidId = (reply: FastifyReply) =>
  failPolicyRequest(reply, 400, 'bad_request', 'Invalid source id');

export function registerDockwatchSourcesRoutes(
  app: FastifyInstance, auth: SessionCtx, port: CustomSourcesPort,
): void {
  const base = writeBase(auth);

  app.get('/admin/dockwatch/sources', async (req, reply) => {
    if (!requireSession(req, reply, auth)) return;
    try {
      return reply.send(await port.list());
    } catch {
      return failPolicyRequest(reply, 500, 'sources_failed', 'Could not load the sources');
    }
  });

  app.get<IdParams & { Querystring: { version?: string } }>('/admin/dockwatch/sources/:id', async (req, reply) => {
    if (!requireSession(req, reply, auth)) return;
    if (!SOURCE_ID_RE.test(req.params.id)) return invalidId(reply);
    const { version } = req.query;
    if (version !== undefined && !/^[1-9]\d{0,8}$/.test(version)) return failPolicyRequest(reply, 400, 'bad_request', 'Invalid version');
    try {
      const detail = await port.get(req.params.id, version === undefined ? undefined : Number(version));
      if (!detail) return failPolicyRequest(reply, 404, 'not_found', 'Source not found');
      return reply.send(detail);
    } catch {
      return failPolicyRequest(reply, 500, 'sources_failed', 'Could not load the source');
    }
  });

  app.post('/admin/dockwatch/sources', { ...base, bodyLimit: SOURCE_BODY_LIMIT }, async (req, reply) => {
    const actor = policyActor(req, auth);
    try {
      const result = await port.save(req.body, actor);
      if (!result.ok) return failPolicyRequest(reply, 422, 'invalid_definition', 'The definition was refused', result.errors);
      logger.info('Dockwatch source saved', { actor, id: result.id, version: result.version });
      return reply.send({ ok: true, id: result.id, version: result.version });
    } catch {
      logger.error('Dockwatch source save failed', { actor });
      return failPolicyRequest(reply, 500, 'sources_failed', 'Could not save the definition');
    }
  });

  app.post(
    '/admin/dockwatch/sources/test',
    { ...base, config: { rateLimit: { max: 5, timeWindow: '1 minute' } }, bodyLimit: SOURCE_BODY_LIMIT },
    async (req, reply) => {
      const actor = policyActor(req, auth);
      try {
        const result = await port.test(req.body);
        if (!result.ok) logger.info('Dockwatch source test refused', { actor });
        return reply.send(result);
      } catch {
        logger.error('Dockwatch source test failed', { actor });
        return failPolicyRequest(reply, 500, 'sources_failed', 'Could not test the definition');
      }
    },
  );

  app.post(
    '/admin/dockwatch/sources/dry-run',
    { ...base, config: { rateLimit: { max: 20, timeWindow: '1 minute' } }, bodyLimit: SOURCE_BODY_LIMIT },
    async (req, reply) => {
      try {
        return reply.send(await port.dryRun(req.body));
      } catch {
        logger.error('Dockwatch source dry run failed', { actor: policyActor(req, auth) });
        return failPolicyRequest(reply, 500, 'sources_failed', 'Could not run the sample');
      }
    },
  );

  app.post<IdParams>('/admin/dockwatch/sources/:id/activate', base, async (req, reply) => {
    if (!SOURCE_ID_RE.test(req.params.id)) return invalidId(reply);
    const version = bodyOf(req.body)?.['version'];
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
      return failPolicyRequest(reply, 400, 'bad_request', 'Expected {"version": number}');
    }
    const actor = policyActor(req, auth);
    try {
      const ok = await port.activate(req.params.id, version, actor);
      if (!ok) return failPolicyRequest(reply, 404, 'not_found', 'Source or version not found');
      logger.info('Dockwatch source activated', { actor, id: req.params.id, version });
      return reply.send({ ok: true });
    } catch {
      logger.error('Dockwatch source activate failed', { actor, id: req.params.id });
      return failPolicyRequest(reply, 500, 'sources_failed', 'Could not activate the source');
    }
  });

  app.post<IdParams>('/admin/dockwatch/sources/:id/deactivate', base, async (req, reply) => {
    if (!SOURCE_ID_RE.test(req.params.id)) return invalidId(reply);
    const actor = policyActor(req, auth);
    try {
      await port.deactivate(req.params.id, actor);
      logger.info('Dockwatch source deactivated', { actor, id: req.params.id });
      return reply.send({ ok: true });
    } catch {
      logger.error('Dockwatch source deactivate failed', { actor, id: req.params.id });
      return failPolicyRequest(reply, 500, 'sources_failed', 'Could not deactivate the source');
    }
  });

  app.put<IdParams>('/admin/dockwatch/sources/:id/enabled', base, async (req, reply) => {
    if (!SOURCE_ID_RE.test(req.params.id)) return invalidId(reply);
    const enabled = bodyOf(req.body)?.['enabled'];
    if (typeof enabled !== 'boolean') return failPolicyRequest(reply, 400, 'bad_request', 'Expected {"enabled": boolean}');
    const actor = policyActor(req, auth);
    try {
      const ok = await port.setFeatured(req.params.id, enabled, actor);
      if (!ok) return failPolicyRequest(reply, 404, 'not_found', 'No built-in source has this id');
      logger.info('Built-in Dockwatch source switched', { actor, id: req.params.id, enabled });
      return reply.send({ ok: true });
    } catch {
      logger.error('Built-in Dockwatch source switch failed', { actor, id: req.params.id });
      return failPolicyRequest(reply, 500, 'sources_failed', 'Could not switch the source');
    }
  });

  app.put<IdParams>('/admin/dockwatch/sources/:id/mode', base, async (req, reply) => {
    if (!SOURCE_ID_RE.test(req.params.id)) return invalidId(reply);
    const body = bodyOf(req.body);
    const mode = body?.['mode'];
    if (typeof mode !== 'string' || !MODES.includes(mode as SourceModeView)) {
      return failPolicyRequest(reply, 400, 'bad_request', 'Mode must be audit, review or block');
    }
    const target = mode as SourceModeView;
    if (target !== 'audit' && body?.['confirm'] !== true) {
      return failPolicyRequest(reply, 400, 'confirm_required', `Promoting to ${target} requires confirmation`);
    }
    const actor = policyActor(req, auth);
    try {
      const ok = await port.setMode(req.params.id, target, actor);
      if (!ok) return failPolicyRequest(reply, 404, 'not_found', 'Source not found');
      logger.info('Dockwatch source mode changed', { actor, id: req.params.id, mode: target });
      return reply.send({ ok: true });
    } catch {
      logger.error('Dockwatch source mode change failed', { actor, id: req.params.id });
      return failPolicyRequest(reply, 500, 'sources_failed', 'Could not change the mode');
    }
  });
}
