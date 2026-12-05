import { describe, it, expect } from 'vitest';
import { renderApprovalsPage } from '../../../src/services/admin/adapters/fastify/web/pages/approvals.js';
import { renderMonitorPage } from '../../../src/services/admin/adapters/fastify/web/pages/monitor.js';

const row = (id: string) => ({
  id, tool: 'kubectl', argv: ['get'], rule: 'approval_subcommand_paths',
  matched: null, status: 'pending' as const, requested_at: 1, expires_at: 2, cwd: null,
});

describe('approvals deep link', () => {
  it('shows the swipe deck for the plain pending queue', () => {
    expect(renderApprovalsPage({ rows: [row('a'), row('b')], activeTab: 'pending' })).toContain('id="swipe-deck"');
  });

  it('shows the selected request instead of the swipe deck when ?id matches', () => {
    const html = renderApprovalsPage({ rows: [row('a'), row('b')], activeTab: 'pending', selectedId: 'b' });
    expect(html).not.toContain('id="swipe-deck"');
  });

  it('falls back to the swipe deck when ?id is unknown', () => {
    const html = renderApprovalsPage({ rows: [row('a')], activeTab: 'pending', selectedId: 'zzz' });
    expect(html).toContain('id="swipe-deck"');
  });
});

describe('monitor', () => {
  const metric = { tool: 'kubectl', total: 5, allow: 5, deny: 0, rule_denies: {}, last_ts: 1, buckets_24h: [...Array(23).fill(0), 5] };

  it('draws the 24h traffic chart from buckets_24h', () => {
    const html = renderMonitorPage({ entries: [], tools: [], metrics: [metric] });
    expect(html).toContain('Calls per hour, last 24 hours');
  });

  it('pre-selects the ?tool filter, escaped, and offers it as an option', () => {
    const html = renderMonitorPage({ entries: [], tools: [], metrics: [], initialTool: 'x"><script>alert(1)</script>' });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('auditPage(null, &quot;x\\&quot;&gt;&lt;script&gt;');
    expect(html).toContain('<option value="x&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;">');
  });
});
