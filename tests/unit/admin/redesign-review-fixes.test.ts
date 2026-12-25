import { describe, it, expect } from 'vitest';
import { renderApprovalsPage } from '../../../src/services/admin/adapters/fastify/web/pages/approvals.js';
import { renderMonitorPage } from '../../../src/services/admin/adapters/fastify/web/pages/monitor.js';

const row = (id: string) => ({
  id, tool: 'kubectl', argv: ['get'], rule: 'approval_subcommand_paths',
  matched: null, status: 'pending' as const, requested_at: 1, expires_at: 2, cwd: null,
});

describe('approvals deep link', () => {
  it('selects the first pending request by default in the decision queue', () => {
    const html = renderApprovalsPage({ rows: [row('a'), row('b')], activeTab: 'pending' });
    expect(html).toContain('class="q"');
    expect(html).toContain('id="approval-a" class="is-on"');
    expect(html).toContain('data-id="a"');
  });

  it('selects the matching request when ?id matches', () => {
    const html = renderApprovalsPage({ rows: [row('a'), row('b')], activeTab: 'pending', selectedId: 'b' });
    expect(html).toContain('id="approval-b" class="is-on"');
    expect(html).toContain('data-id="b"');
  });

  it('falls back to the first request when ?id is unknown', () => {
    const html = renderApprovalsPage({ rows: [row('a')], activeTab: 'pending', selectedId: 'zzz' });
    expect(html).toContain('id="approval-a" class="is-on"');
    expect(html).toContain('data-id="a"');
  });
});

describe('monitor', () => {
  const metric = { tool: 'kubectl', total: 5, allow: 5, deny: 0, rule_denies: {}, last_ts: 1, buckets_24h: [...Array(23).fill(0), 5] };

  it('draws the 24h traffic chart from buckets_24h', () => {
    const html = renderMonitorPage({ entries: [], tools: [], metrics: [metric] });
    expect(html).toContain('Calls per hour, last 24 hours');
  });

  it('draws each deny rule as a share of the most frequent one', () => {
    const html = renderMonitorPage({ entries: [], tools: [], metrics: [{ ...metric, deny: 5, rule_denies: { often: 4, once: 1 } }] });
    expect([...html.matchAll(/bg-destructive" style="width:(\d+)%"/g)].map(m => m[1])).toEqual(['100', '25']);
  });

  it('pre-selects the ?tool filter, escaped, and offers it as an option', () => {
    const html = renderMonitorPage({ entries: [], tools: [], metrics: [], initialTool: 'x"><script>alert(1)</script>' });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('auditPage(null, &quot;x\\&quot;&gt;&lt;script&gt;');
    expect(html).toContain('<option value="x&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;">');
  });
});
