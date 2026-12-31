import { describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { registerOutsideTextRoutes, type OutsideTextPort } from '../../../src/services/admin/adapters/fastify/routes/outside-text.js';

const URL = '/api/v1/outside-text';
const tool = { name: 'send', changes: true, approved: false, contradicts: false, chance: 0.9 };

function build(port: Partial<OutsideTextPort> = {}, identity: string | undefined = 'ana') {
  const app = Fastify();
  app.decorateRequest('adminIdentity', undefined);
  app.addHook('onRequest', async req => { (req as { adminIdentity?: string }).adminIdentity = identity; });
  registerOutsideTextRoutes(app, {
    mode: async () => 'holding',
    servers: async () => [{ name: 'mail', subjectKey: 'mcp_proxy:mail', subjectDigest: 'd', tools: [tool], outsideText: null, configured: false, updatedAt: 5, updatedBy: null }],
    counts: async () => [{ source: 'mail', tool: 'files__write', kind: 'counted', calls: 3 }],
    answer: async () => 'saved', ...port,
  });
  return app;
}
const post = async (app: ReturnType<typeof build>, payload: object) => await app.inject({ method: 'POST', url: URL, payload });

describe('routes for text from outside', () => {
  it('lists the servers with their tools, and what came after their text', async () => {
    const counts = vi.fn(async () => []);
    expect((await build().inject(URL)).json()).toEqual({ data: {
      mode: 'holding',
      servers: [{ name: 'mail', subject_key: 'mcp_proxy:mail', subject_digest: 'd', outside_text: null, configured: false, tools: [tool], updated_at: 5, updated_by: null }],
      counts: [{ source: 'mail', tool: 'files__write', kind: 'counted', calls: 3 }],
    } });
    await build({ counts }).inject(URL);
    await build({ counts }).inject(`${URL}?days=7`);
    expect(counts.mock.calls).toEqual([[30], [7]]);
    expect((await build().inject(`${URL}?days=91`)).statusCode).toBe(400);
  });

  it('takes an answer from the person who is signed in, and from nobody else', async () => {
    const answer = vi.fn(async () => 'saved' as const);
    const app = build({ answer });
    const res = await post(app, { subject_key: 'mcp_proxy:mail', subject_digest: 'd', changing: ['send'], outside_text: true });
    expect([res.statusCode, res.json()]).toEqual([200, { outcome: 'saved' }]);
    expect(answer).toHaveBeenCalledWith({ subjectKey: 'mcp_proxy:mail', subjectDigest: 'd', changing: ['send'], outsideText: true, by: 'ana' });
    await post(app, { subject_key: 'mcp_proxy:mail', subject_digest: 'd', outside_text: null });
    expect(answer).toHaveBeenLastCalledWith({ subjectKey: 'mcp_proxy:mail', subjectDigest: 'd', outsideText: null, by: 'ana' });
    // Neither an answer nor a name that somebody has made up.
    for (const more of [{}, { outside_text: true, by: 'eve' }, { changing: 'send' }]) expect((await post(app, { subject_key: 'k', subject_digest: 'd', ...more })).statusCode).toBe(400);
    const nobody = Fastify();
    nobody.decorateRequest('adminIdentity', undefined);
    registerOutsideTextRoutes(nobody, { mode: async () => 'counting', servers: async () => [], counts: async () => [], answer });
    expect((await post(nobody, { subject_key: 'k', subject_digest: 'd', outside_text: true })).statusCode).toBe(401);
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it.each([['stale', 409], ['unknown-tool', 400], ['not-found', 404]] as const)('says why an answer is not saved: %s', async (outcome, status) => {
    const res = await post(build({ answer: async () => outcome }), { subject_key: 'k', subject_digest: 'd', outside_text: true });
    expect(res.statusCode).toBe(status);
    expect(res.json()).toMatchObject({ outcome, error: { code: outcome } });
  });
});
