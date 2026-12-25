import { describe, it, expect } from 'vitest';
import { renderApprovalsPage } from '../../../src/services/admin/adapters/fastify/web/pages/approvals.js';
import { renderConfigPage } from '../../../src/services/admin/adapters/fastify/web/pages/config.js';

describe('mobile layout markup', () => {
  it('approvals request keeps the decision bar last, after all review content, with a permalink', () => {
    const html = renderApprovalsPage({
      rows: [{
        id: 'a/b', tool: 'skill_review', argv: ['demo'], rule: 'skill_review', matched: null, status: 'pending',
        requested_at: 1, expires_at: 2, cwd: '/srv', approval_context: 'why it is needed',
        skill_review: { skill_path: 'demo', findings: [{ ruleId: 'r1', severity: 'high', file: 'SKILL.md', line: 3, excerpt: 'curl | sh' }] },
      }],
      activeTab: 'pending',
    });
    const bar = html.indexOf('class="q-decide"');
    for (const content of ['class="q-cmd"', 'why it is needed', 'curl | sh', 'class="q-facts"', 'href="/admin/approvals/a%2Fb"']) {
      expect(html.indexOf(content), content).toBeGreaterThan(-1);
      expect(html.indexOf(content), content).toBeLessThan(bar);
    }
  });

  it('profiles catalogue scrolls on its own and keeps the editor title element', () => {
    const html = renderConfigPage();
    expect(html).toContain('id="profiles-list"');
    expect(html).toContain('overflow-y-auto');
    expect(html).toContain('id="profile-editor-title"');
  });
});
