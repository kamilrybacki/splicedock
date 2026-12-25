import { describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { registerMcpReviewRoutes, type McpReviewPort } from '../../../src/services/admin/adapters/fastify/routes/mcp-reviews.js';

function build(identity: string | undefined, port: McpReviewPort) {
  const app = Fastify();
  app.decorateRequest('adminIdentity', undefined);
  app.addHook('onRequest', async req => { (req as { adminIdentity?: string }).adminIdentity = identity; });
  registerMcpReviewRoutes(app, port);
  return app;
}
const body = { subject_key: 'k', subject_digest: 'd', findings_digest: 'f', decision: 'approved' };

describe('mcp review routes', () => {
  it('uses the authenticated identity, never the body, as approver', async () => {
    const decide = vi.fn().mockResolvedValue({ outcome: 'requested', approvalId: 'ap1' });
    const app = build('alice', { listPending: async () => [], decide });
    const res = await app.inject({ method: 'POST', url: '/api/v1/mcp-reviews/decide', payload: { ...body, by: 'mallory' } });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ outcome: 'requested', approval_id: 'ap1' });
    expect(decide).toHaveBeenCalledWith({ subjectKey: 'k', subjectDigest: 'd', findingsDigest: 'f', status: 'approved', by: 'alice' });
  });
  it('401 without identity, 400 on bad body', async () => {
    const port: McpReviewPort = { listPending: async () => [], decide: async () => ({ outcome: 'requested' as const }) };
    expect((await build(undefined, port).inject({ method: 'POST', url: '/api/v1/mcp-reviews/decide', payload: body })).statusCode).toBe(401);
    expect((await build('a', port).inject({ method: 'POST', url: '/api/v1/mcp-reviews/decide', payload: { decision: 'x' } })).statusCode).toBe(400);
  });
  it.each([
    ['stale', 409, 'The subject changed since it was listed. List the reviews again.'],
    ['already-decided', 409, 'This subject was already decided.'],
    ['not-found', 404, 'No such pending review.'],
  ] as const)('gives the reason when a decision is %s', async (outcome, status, message) => {
    const res = await build('a', { listPending: async () => [], decide: async () => ({ outcome }) }).inject({ method: 'POST', url: '/api/v1/mcp-reviews/decide', payload: body });
    expect([res.statusCode, res.json()]).toEqual([status, { outcome, error: { code: outcome, message } }]);
  });
  it('lists pending reviews', async () => {
    const port: McpReviewPort = { listPending: async () => [{ subjectKey: 'k', subjectDigest: 'd', findingsDigest: 'f', findingsJson: '{"signals":[]}', createdAt: 1 }], decide: async () => ({ outcome: 'requested' as const }) };
    const res = await build('a', port).inject({ method: 'GET', url: '/api/v1/mcp-reviews' });
    expect(res.json().data[0].subject_key).toBe('k');
    expect(res.json().data[0].findings).toEqual({ signals: [] });
  });
});
