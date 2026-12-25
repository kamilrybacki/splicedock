// Admin routes for operator review of held MCP subjects (ADR 0017). The approver is the
// authenticated admin identity; the body can never name who approved. A decision only
// opens a consent-flow approval (202); the review changes when that approval is approved.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

export interface McpReviewView {
  readonly subjectKey: string;
  readonly subjectDigest: string;
  readonly findingsDigest: string;
  readonly findingsJson: string | null;
  readonly createdAt: number;
}

/** Port supplied by the composition root so the admin layer never imports mcp-guard. */
export interface McpReviewPort {
  listPending(): Promise<readonly McpReviewView[]>;
  decide(input: {
    subjectKey: string; subjectDigest: string; findingsDigest: string;
    status: 'approved' | 'rejected'; by: string;
  }): Promise<{ outcome: 'requested' | 'already-decided' | 'stale' | 'not-found'; approvalId?: string }>;
}

const decisionBody = z.object({
  subject_key: z.string().min(1).max(512),
  subject_digest: z.string().min(1).max(128),
  findings_digest: z.string().min(1).max(128),
  decision: z.enum(['approved', 'rejected']),
});

/** The answer to a decision that opens no approval. */
export const REVIEW_REFUSALS = {
  'already-decided': { status: 409, message: 'This subject was already decided.' },
  stale: { status: 409, message: 'The subject changed since it was listed. List the reviews again.' },
  'not-found': { status: 404, message: 'No such pending review.' },
} as const;

export function registerMcpReviewRoutes(app: FastifyInstance, port: McpReviewPort): void {
  app.get('/api/v1/mcp-reviews', async (_req, reply) => {
    const data = await port.listPending();
    return reply.send({ data: data.map(r => ({
      subject_key: r.subjectKey, subject_digest: r.subjectDigest,
      findings_digest: r.findingsDigest, findings: r.findingsJson ? JSON.parse(r.findingsJson) : null, created_at: r.createdAt,
    })) });
  });

  app.post('/api/v1/mcp-reviews/decide', async (req, reply) => {
    if (!req.adminIdentity) {
      return reply.code(401).send({ error: { code: 'unauthorized', message: 'No authenticated identity' } });
    }
    const parsed = decisionBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'invalid_body', message: 'invalid review decision' } });
    }
    const b = parsed.data;
    const { outcome, approvalId } = await port.decide({
      subjectKey: b.subject_key, subjectDigest: b.subject_digest,
      findingsDigest: b.findings_digest, status: b.decision, by: req.adminIdentity,
    });
    if (outcome !== 'requested') {
      const { status, message } = REVIEW_REFUSALS[outcome];
      return reply.code(status).send({ outcome, error: { code: outcome, message } });
    }
    return reply.code(202).send({ outcome, approval_id: approvalId });
  });
}
