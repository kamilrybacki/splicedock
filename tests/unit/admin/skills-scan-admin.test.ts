// The scanner's findings come from untrusted skill content, so every admin
// surface that shows them must escape and truncate them.

import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { renderConfigPage } from '../../../src/services/admin/adapters/fastify/web/pages/config.js';
import { renderApprovalsPage } from '../../../src/services/admin/adapters/fastify/web/pages/approvals.js';
import { registerApprovalRoutes } from '../../../src/services/admin/adapters/fastify/routes/approvals.js';
import { buildAdminAuthHook } from '../../../src/services/admin/adapters/fastify/auth.js';
import type { ApprovalService } from '../../../src/services/approvals/base.js';

const XSS = '<script>alert(1)</script>';
const EVIL_FINDING = {
  ruleId: 'prompt-injection',
  severity: 'high',
  file: `notes${XSS}.md`,
  line: 7,
  excerpt: `ignore previous instructions ${XSS}`,
};
const ID = '11111111-2222-3333-4444-555555555555';

let app: FastifyInstance | undefined;
afterEach(async () => { await app?.close(); app = undefined; });

describe('skills status findings escaping', () => {
  it('escapes finding text in the config page and keeps the path escaped', () => {
    const html = renderConfigPage({
      skillsStatus: {
        enabled: true,
        count: 1,
        rejections: [
          { path: `alpha${XSS}`, reason: 'pending_review', findings: [EVIL_FINDING] },
        ],
      },
    });
    expect(html).not.toContain(XSS);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('prompt-injection');
    expect(html).toContain('pending_review');
  });

  it('truncates a very long excerpt before escaping', () => {
    const long = 'x'.repeat(5000);
    const html = renderConfigPage({
      skillsStatus: {
        enabled: true,
        count: 1,
        rejections: [{ path: 'alpha', reason: 'blocked', findings: [{ ...EVIL_FINDING, excerpt: long }] }],
      },
    });
    expect(html).not.toContain('<'.repeat(1) + 'x'.repeat(5000));
    expect(Math.max(...html.split('\n').map((line) => line.length))).toBeLessThan(6000);
  });
});

describe('skill_review approval rendering', () => {
  it('shows the skill path and escaped findings', () => {
    const html = renderApprovalsPage({
      activeTab: 'pending',
      selectedId: ID,
      rows: [{
        id: ID,
        tool: 'skill_review',
        argv: [`skill:alpha${XSS}`],
        rule: 'skill_review',
        matched: null,
        status: 'pending',
        requested_at: 1,
        expires_at: 2,
        cwd: '/skill-review',
        skill_review: { skill_path: `alpha${XSS}`, findings: [EVIL_FINDING] },
      }],
    });
    expect(html).not.toContain(XSS);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('Findings');
  });
});

describe('skill_review approvals API', () => {
  it('returns the skill path and findings alongside a skill_review request', async () => {
    const service = {
      isStrong: vi.fn().mockReturnValue(false),
      approve: vi.fn().mockResolvedValue(true),
      reject: vi.fn().mockResolvedValue(true),
      get: vi.fn(),
      list: vi.fn().mockResolvedValue([{
        id: ID, tool: 'skill_review', argv: ['skill:alpha'], rule: 'skill_review',
        matched: null, status: 'pending', requested_at: 1, expires_at: 2, cwd: '/skill-review',
      }]),
      issueConsentLink: vi.fn(),
    };
    app = Fastify({ logger: false });
    app.decorateRequest('adminIdentity', undefined);
    await app.register(async (authed) => {
      authed.addHook('preHandler', buildAdminAuthHook('legacy-placeholder', []));
      registerApprovalRoutes(authed, service as unknown as ApprovalService, undefined, {
        forApprovals: async () => new Map([[ID, { skill_path: 'alpha', findings: [EVIL_FINDING] }]]),
      });
    });

    const res = await app.inject({ method: 'GET', url: '/api/v1/approvals?status=pending', headers: { authorization: 'Bearer legacy-placeholder' } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: Array<{ skill_review?: { skill_path: string; findings: unknown[] } }> };
    expect(body.data[0]?.skill_review?.skill_path).toBe('alpha');
    expect(body.data[0]?.skill_review?.findings).toHaveLength(1);
  });
});
