// GET /admin/dockwatch/{mcp-policy,codemode-policy} returns
// {policy, updatedAt: epochMs|null, updatedBy: string|null, limits, builtins?}.
// builtins (MCP only) lists shipped enabled/severity/weight/category and pattern toggles.
// PUT accepts the entire policy object (version: 1; {} restores defaults).
// MCP fields: builtins (check ids -> {enabled?,severity?,weight?}; pattern ids -> {enabled?}),
// custom [{id,description,pattern,flags,scope,category,effect,weight?,enabled}],
// scoring {reviewThreshold?,weights?,categoryCaps?}, judge {enabled,required,criteria,maxChars?,cacheTtlMs?}.
// Code Mode fields: mode, model (shared model override), scriptPrompt, tracePrompt,
// criteria, timeoutMs, maxScriptChars, maxStaticCalls. Absent fields inherit defaults/env.
// Criteria: [{id,name,prompt,severity,enabled}]. No URL or API key in these documents.
// PUT returns {ok:true} or {ok:false,error:{code,message,details?}} (422 for invalid policy).
// GET /admin/dockwatch/scan-policy includes judge.sharedBy with skills, mcp, code-mode.
import type { FastifyInstance } from 'fastify';
import { logger } from '../../../../../common/logger.js';
import { BODY_LIMIT, failPolicyRequest, policyActor, policyWriteGuard, safePolicyError } from './scan-policy-route.js';
import { requireSession, type buildSessionCtx } from './session.js';
import type { DockwatchPolicyPorts } from './types.js';

export function registerDockwatchPolicyRoutes(
  app: FastifyInstance, auth: ReturnType<typeof buildSessionCtx>, ports: DockwatchPolicyPorts,
): void {
  const policies = [['mcp-policy', ports.mcp], ['codemode-policy', ports.codeMode]] as const;
  for (const [kind, port] of policies) {
    const path = `/admin/dockwatch/${kind}`;
    app.get(path, async (req, reply) => {
      if (!requireSession(req, reply, auth)) return;
      try {
        return reply.send(await port.get());
      } catch {
        return failPolicyRequest(reply, 500, 'policy_failed', 'Could not load the policy');
      }
    });
    app.put(path, {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      onRequest: policyWriteGuard(auth), errorHandler: safePolicyError, bodyLimit: BODY_LIMIT,
    }, async (req, reply) => {
      const actor = policyActor(req, auth);
      try {
        const result = await port.save(req.body, actor);
        if (!result.ok) return failPolicyRequest(reply, 422, 'invalid_policy', 'The policy was refused', result.errors);
        logger.info('Dockwatch policy saved', { actor, kind });
        return reply.send({ ok: true });
      } catch {
        logger.error('Dockwatch policy save failed', { actor, kind });
        return failPolicyRequest(reply, 500, 'policy_failed', 'Could not save the policy');
      }
    });
  }
}
