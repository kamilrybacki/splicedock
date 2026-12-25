import { describe, expect, it } from 'vitest';
import { renderApprovalsPage, type ApprovalRowSummary } from '../../../src/services/admin/adapters/fastify/web/pages/approvals.js';

const row: ApprovalRowSummary = {
  id: 'a1', tool: 'gh', argv: ['pr', 'merge', '1'], rule: 'approval_subcommand_paths', matched: 'pr merge', status: 'pending',
  requested_at: 1000, expires_at: 601_000, profile: 'coding', cwd: '/srv/app', level: 'weak',
};
const card = (change: Partial<ApprovalRowSummary> = {}): string => {
  const html = renderApprovalsPage({ rows: [{ ...row, ...change }], activeTab: change.status ?? 'pending' });
  return html.slice(html.indexOf('<article'), html.indexOf('</article>'));
};
const fact = (html: string, name: string): string | undefined =>
  new RegExp(`<dt[^>]*>${name}</dt><dd>(.*?)</dd>`, 's').exec(html)?.[1]?.replace(/<[^>]+>/g, '').trim();
const command = (html: string): string | undefined => /<pre class="q-cmd">(.*?)<\/pre>/s.exec(html)?.[1]?.replace(/<[^>]+>/g, '');
const KEY_HINT = 'Requires a WebAuthn security key tap before approving.';

describe('the card of a held call', () => {
  it('names the profile that asks and the directory of a command', () => {
    expect(fact(card(), 'Profile')).toBe('coding');
    expect(fact(card(), 'Where')).toBe('/srv/app');
    expect(fact(card({ cwd: null }), 'Where')).toContain('none recorded');
  });

  it('shows no directory for a tool call, which has none', () => {
    const html = card({ rule: 'args_policy', cwd: 'args:v1', argv: ['{"id":"7"}'] });
    expect(fact(html, 'Profile')).toBe('coding');
    expect(fact(html, 'Where')).toBeUndefined();
    expect(html).not.toContain('args:v1');
  });

  it.each(['skill_review', 'mcp_review'])('shows neither for a %s request of the gateway itself', (rule) => {
    const html = card({ rule, tool: rule, profile: `system:${rule}`, cwd: `/${rule}` });
    expect(fact(html, 'Profile')).toBeUndefined();
    expect(fact(html, 'Where')).toBeUndefined();
  });

  it('says that a security key is needed, and explains it only then', () => {
    expect(fact(card({ level: 'strong' }), 'Consent')).toContain('Hardware key tap');
    expect(card({ level: 'strong' })).toContain(KEY_HINT);
    expect(fact(card(), 'Consent')).toBe('Standard');
    expect(card()).not.toContain(KEY_HINT);
  });

  it.each([['admin_api', 'Standard'], ['grant', 'Learned grant'], ['weak_credential', 'One-time credential']])(
    'says what approved a finished request: %s', (consent_method, text) => {
      expect(fact(card({ status: 'consumed', consent_method }), 'Consent')).toBe(text);
    });

  it('tells one argument with a space from two arguments', () => {
    expect(command(card({ argv: ['pr', 'merge', '1', '--admin'] }))).toBe('$ gh pr merge 1 --admin');
    expect(command(card({ argv: ['pr', 'merge', '1 --admin'] }))).toBe('$ gh pr merge &quot;1 --admin&quot;');
  });

  it('writes out characters that nobody can see, in the command and in the raw payload', () => {
    const html = card({ argv: ['pr', 'comment', 'a\u202eb'] });
    expect(html).not.toContain('\u202e');
    expect(html.split('a\\u202eb')).toHaveLength(3);
  });

  it('still marks what the rule matched', () => {
    expect(card()).toContain('<mark>pr merge</mark> 1');
  });

  it('marks it inside an argument as well, and tells a flag from the same text there', () => {
    expect(card({ argv: ['api', 'say "pr merge --x" now', '--method', 'POST'] }))
      .toContain('gh api &quot;say \\&quot;<mark>pr merge</mark> --x\\&quot; now&quot; <span class="q-flag">--method</span> POST');
  });

  it('shows a very long argument without a delay', () => {
    const start = performance.now();
    expect(card({ argv: [`${'"'.repeat(200_000)}pr merge`] })).toContain('<mark>pr merge</mark>');
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
