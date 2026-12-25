import { describe, expect, it } from 'vitest';
import { renderOverviewPage, type OverviewPending } from '../../../src/services/admin/adapters/fastify/web/pages/overview.js';
import { FEATURES } from '../../../src/services/runtime-settings/index.js';

const base = { toolNames: [], metrics: [], recent: [], recentDenies: [] };
const held: OverviewPending = { id: 'a1', tool: 'kubectl', argv: ['delete', 'pod', 'web-0'], rule: 'approval_subcommands' };

/** The page does not know which protections are on, so it must not vouch for them. */
const PROMISES = /everything is protected|active protections|every MCP call|running within policy/i;

describe('overview heading', () => {
  it.each([
    ['nothing is waiting', []],
    ['a call is waiting', [held]],
    ['the approvals list cannot be read', null],
  ])('does not vouch for protections when %s', (_name, pending) => {
    expect(renderOverviewPage({ ...base, pending })).not.toMatch(PROMISES);
  });

  it('says that nothing is waiting and where to see the protections', () => {
    const html = renderOverviewPage({ ...base, pending: [] });
    expect(html).toContain('No approvals are waiting');
    expect(html).toContain('Open Guard to see which protections are on.');
  });

  it('counts the waiting calls and says that they have not run', () => {
    expect(renderOverviewPage({ ...base, pending: [held] })).toContain('1 call needs your approval');
    const two = renderOverviewPage({ ...base, pending: [held, { ...held, id: 'a2' }] });
    expect(two).toContain('2 calls need your approval');
    expect(two).toContain('They have not run. Review them below.');
  });

  it('says when a call needs a security key, and shows where each argument ends', () => {
    expect(renderOverviewPage({ ...base, pending: [held] })).not.toContain('Security key');
    const html = renderOverviewPage({ ...base, pending: [{ ...held, level: 'strong', argv: ['merge', '1 --admin'] }] });
    expect(html).toContain('Security key');
    expect(html).toContain('merge &quot;1 --admin&quot;');
  });

  it('counts held calls in the deny rate and says so', () => {
    const metrics = [{ tool: 'kubectl', total: 1, allow: 0, deny: 1 }];
    const html = renderOverviewPage({ ...base, toolNames: ['kubectl'], metrics, pending: [held] });
    expect(html).toContain('1 blocked or held');
    expect(html).toContain('1 tool registered');
    expect(html).toContain('1 call</span>');
  });

  it('does not claim an empty queue when the approvals list cannot be read', () => {
    const html = renderOverviewPage({ ...base, pending: null });
    expect(html).not.toContain('No approvals are waiting');
    expect(html).toContain('The list of waiting approvals is not available.');
  });
});

describe('Guard switches', () => {
  it('do not say that packages are checked: only the host of an MCP server is compared with the feeds', () => {
    for (const { description, warning } of FEATURES) expect(`${description} ${warning}`).not.toMatch(/package/i);
  });
});
