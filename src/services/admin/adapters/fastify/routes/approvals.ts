// Admin routes for the per-call approval workflow used by policies with
// approval_subcommands or approval_subcommand_paths. Mounts under the auth-gated plugin scope so every
// endpoint requires either the Bearer Authorization header or the WebUI
// session cookie.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import type { ApprovalService } from '../../../../approvals/base.js';
import { BUILT_IN_GRANT_EXCEPTION_LABELS } from '../../../../policy/grants/config.js';
import type { SkillReviewView } from '../web/types.js';

/** Maps skill_review approval ids to the skill path and scanner findings. */
export interface ApprovalSkillReviews {
  forApprovals(ids: readonly string[]): Promise<ReadonlyMap<string, SkillReviewView>>;
}

async function withSkillReviews<T extends { id: string; tool: string }>(
  rows: readonly T[],
  skillReviews: ApprovalSkillReviews | undefined,
): Promise<Array<T & { skill_review?: SkillReviewView }>> {
  const ids = rows.filter(row => row.tool === 'skill_review').map(row => row.id);
  if (ids.length === 0 || skillReviews === undefined) return [...rows];
  const views = await skillReviews.forApprovals(ids);
  return rows.map(row => (row.tool === 'skill_review' && views.has(row.id)
    ? { ...row, skill_review: views.get(row.id) }
    : row));
}

/**
 * The approver is always the authenticated admin identity attached by the auth
 * hook. `body.approver` is accepted for backward compatibility but ignored: it
 * is caller-controlled and must never be recorded as who approved.
 */
function authenticatedApprover(req: FastifyRequest, reply: FastifyReply): string | null {
  if (req.adminIdentity) return req.adminIdentity;
  reply.code(401).send({ error: { code: 'unauthorized', message: 'No authenticated identity' } });
  return null;
}

function exceptionProblem(tool: unknown, verbPath: unknown, remove: unknown): string | undefined {
  if (typeof tool !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(tool)) return "'tool' must be the name of a tool: up to 100 letters, digits, '-' or '_'";
  if (typeof verbPath !== 'string' || !/^[a-zA-Z0-9_ *-]{1,100}$/.test(verbPath)) return "'verb_path' must be a verb such as 'rollout restart', or '*' for all";
  return typeof remove === 'boolean' ? undefined : "'remove' must be true or false";
}

export function registerApprovalRoutes(
  app: FastifyInstance,
  service: ApprovalService,
  consentOrigin?: string,
  skillReviews?: ApprovalSkillReviews,
): void {
  app.get('/api/v1/grants', async (_req,reply) => reply.send({enabled:service.grants.enabled,data:await service.listGrants(),exceptions:await service.grants.exceptions(),built_in:BUILT_IN_GRANT_EXCEPTION_LABELS}));
  app.post<{Params:{id:string}}>('/api/v1/grants/:id/revoke',async(req,reply)=>{
    const actor=authenticatedApprover(req,reply);if(!actor)return;
    if(await service.grants.revoke(req.params.id==='all'?undefined:req.params.id,actor))return reply.send({ok:true});
    return reply.code(404).send({error:{code:'not_found',message:`Grant '${req.params.id}' not found`}});
  });
  app.post<{Body:{tool?:string;verb_path?:string;remove?:boolean}}>('/api/v1/grant-exceptions',async(req,reply)=>{
    const actor=authenticatedApprover(req,reply);if(!actor)return;
    const {tool='',verb_path='*',remove=false}=req.body ?? {};
    const problem=exceptionProblem(tool,verb_path,remove);
    if(problem)return reply.code(400).send({error:{code:'bad_request',message:problem}});
    await service.grants.setException(tool,verb_path,!remove,actor);return reply.send({ok:true});
  });
  app.get<{ Querystring: { status?: string; limit?: string } }>(
    '/api/v1/approvals',
    async (req, reply) => {
      const status = req.query.status;
      const limit = req.query.limit ? Number.parseInt(req.query.limit, 10) : undefined;
      const rows = await service.list({
        status: status && /^[a-z]+$/.test(status) ? status : undefined,
        limit: Number.isFinite(limit) ? limit : undefined,
      });
      reply.send({ data: await withSkillReviews(rows, skillReviews) });
    },
  );

  app.get<{ Params: { id: string } }>('/api/v1/approvals/:id', async (req, reply) => {
    if (!isUuid(req.params.id)) {
      reply.code(400).send({ error: { code: 'invalid_id', message: 'id must be a UUID' } });
      return;
    }
    const row = await service.get(req.params.id);
    if (!row) {
      reply.code(404).send({ error: { code: 'not_found', message: 'approval not found' } });
      return;
    }
    reply.send({ data: (await withSkillReviews([row], skillReviews))[0] });
  });

  app.post<{ Params: { id: string }; Body: { approver?: string } | undefined }>(
    '/api/v1/approvals/:id/approve',
    async (req, reply) => {
      if (!isUuid(req.params.id)) {
        reply.code(400).send({ error: { code: 'invalid_id', message: 'id must be a UUID' } });
        return;
      }
      const approver = authenticatedApprover(req, reply);
      if (!approver) return;
      if (await service.isStrong(req.params.id)) {
        await service.approve(req.params.id,approver);
        return reply.code(409).send({error:{code:'webauthn_required',message:'WebAuthn required'}});
      }
      const ok = await service.approve(req.params.id, approver);
      if (!ok) {
        reply
          .code(409)
          .send({ error: { code: 'not_pending', message: 'approval is not pending or already expired' } });
        return;
      }
      reply.send({ data: await service.get(req.params.id) });
    },
  );

  // Strong approvals are decided on the WebAuthn consent page, not here. This hands an
  // authenticated admin the one-time link to open (or forward to whoever holds the key).
  app.post<{ Params: { id: string } }>('/api/v1/approvals/:id/consent-link', async (req, reply) => {
    if (!isUuid(req.params.id)) {
      reply.code(400).send({ error: { code: 'invalid_id', message: 'id must be a UUID' } });
      return;
    }
    if (!authenticatedApprover(req, reply)) return;
    if (!consentOrigin) {
      reply.code(409).send({ error: { code: 'consent_disabled', message: 'server.consent.enabled is false, so nobody can approve with a security key.' } });
      return;
    }
    const issued = await service.issueConsentLink(req.params.id);
    if (!issued) {
      reply.code(409).send({ error: { code: 'not_strong_pending', message: 'approval is not a pending strong approval' } });
      return;
    }
    reply.header('Cache-Control', 'no-store').send({ data: { url: `${consentOrigin}/consent/${issued.link}`, expires_at: issued.expires_at } });
  });

  app.post<{ Params: { id: string }; Body: { approver?: string } | undefined }>(
    '/api/v1/approvals/:id/reject',
    async (req, reply) => {
      if (!isUuid(req.params.id)) {
        reply.code(400).send({ error: { code: 'invalid_id', message: 'id must be a UUID' } });
        return;
      }
      const approver = authenticatedApprover(req, reply);
      if (!approver) return;
      const ok = await service.reject(req.params.id, approver);
      if (!ok) {
        reply
          .code(409)
          .send({ error: { code: 'not_pending', message: 'approval is not pending' } });
        return;
      }
      reply.send({ data: await service.get(req.params.id) });
    },
  );
}

function isUuid(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}
