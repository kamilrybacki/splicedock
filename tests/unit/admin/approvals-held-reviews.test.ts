import { describe, it, expect } from 'vitest';
import { renderApprovalsPage } from '../../../src/services/admin/adapters/fastify/web/pages/approvals.js';

const row = (id: string) => ({
  id, tool: 'kubectl', argv: ['get'], rule: 'approval_subcommand_paths',
  matched: null, status: 'pending' as const, requested_at: 1, expires_at: 2, cwd: null,
});

describe('approvals page: MCP Guard reviews held on Protections', () => {
  it('does not claim nothing is waiting when MCP subjects are held for review', () => {
    const html = renderApprovalsPage({ rows: [], activeTab: 'pending', heldReviews: 2 });
    expect(html).not.toContain('Nothing waiting');
    expect(html).toContain('2 MCP subjects held for review');
    expect(html).toContain('href="/admin/dockwatch"');
  });

  it('uses the singular for one held subject', () => {
    const html = renderApprovalsPage({ rows: [], activeTab: 'pending', heldReviews: 1 });
    expect(html).toContain('1 MCP subject held for review');
  });

  it('shows the held-review pointer next to a non-empty queue', () => {
    const html = renderApprovalsPage({ rows: [row('a')], activeTab: 'pending', heldReviews: 3 });
    expect(html).toContain('waiting for you');
    expect(html).toContain('3 MCP subjects held for review');
    expect(html).toContain('href="/admin/dockwatch"');
  });

  it('keeps the plain empty state when nothing is held', () => {
    const html = renderApprovalsPage({ rows: [], activeTab: 'pending', heldReviews: 0 });
    expect(html).toContain('Nothing waiting');
    expect(html).not.toContain('held for review');
  });

  it('shows no pointer on history tabs', () => {
    const html = renderApprovalsPage({ rows: [], activeTab: 'approved', heldReviews: 2 });
    expect(html).not.toContain('held for review');
  });
});
