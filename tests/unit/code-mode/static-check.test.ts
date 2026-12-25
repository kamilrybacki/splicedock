import { describe, expect, it } from 'vitest';
import { analyzeScript, defaultReadOnly, readOnlyMatcher } from '../../../src/services/code-mode/static-check.js';

const ro = defaultReadOnly;
const check = (code: string, maxCalls = 8) => analyzeScript(code, { isReadOnly: ro, maxCalls });

describe('analyzeScript', () => {
  it('accepts literal read-only calls and reports the tools', () => {
    const out = check(`const a = await tools.call('argocd__list_applications', {});
      const b = await tools.call('grafana__query_prometheus', { expr: 'up' });
      return [a, b];`);
    expect(out).toEqual({ clean: true, reasons: [], tools: ['argocd__list_applications', 'grafana__query_prometheus'] });
  });

  it('accepts pure computation and tools.list / tools.search', () => {
    expect(check('return 1 + 2;').clean).toBe(true);
    expect(check(`return tools.search('grafana').length;`).clean).toBe(true);
    expect(check(`return tools.list();`).clean).toBe(true);
  });

  it.each([
    ['a write tool', `await tools.call('vault__write_secret', {});`, /not_read_only/],
    ['a delete tool', `await tools.call('argocd__delete_application', {});`, /not_read_only/],
    ['a secret read', `await tools.call('vault__read_secret', {});`, /not_read_only/],
    ['an unknown tool', `await tools.call('mystery__thing', {});`, /not_read_only/],
    ['a dynamic name', `const n = 'argocd__' + 'list_applications'; await tools.call(n, {});`, /non_literal_tool_name/],
    ['a template name', 'await tools.call(`argocd__${x}`, {});', /non_literal_tool_name/],
    ['a computed name from data', `const l = await tools.call('argocd__list_applications', {}); await tools.call(l.name, {});`, /non_literal_tool_name/],
    ['a call in a for loop', `for (let i = 0; i < 3; i++) await tools.call('argocd__get_application', {});`, /call_in_loop/],
    ['a call in for-of', `for (const a of xs) await tools.call('argocd__get_application', { a });`, /call_in_loop/],
    ['a call in while', `while (x) await tools.call('argocd__get_application', {});`, /call_in_loop/],
    ['a call in map', `await Promise.all(xs.map(x => tools.call('argocd__get_application', { x })));`, /call_in_loop/],
    ['a call in forEach', `xs.forEach(x => tools.call('argocd__get_application', { x }));`, /call_in_loop/],
    ['recursion through a function', `async function f(){ await tools.call('argocd__get_application', {}); await f(); } await f();`, /call_in_function/],
    ['an aliased tools object', `const t = tools; await t.call('argocd__list_applications', {});`, /indirect_tools_access/],
    ['a destructured call', `const { call } = tools; await call('argocd__list_applications', {});`, /indirect_tools_access/],
    ['bracket access', `await tools['call']('argocd__list_applications', {});`, /indirect_tools_access/],
    ['tools passed along', `helper(tools);`, /indirect_tools_access/],
    ['eval', `eval("tools.call('x',{})");`, /dynamic_code/],
    ['Function constructor', `new Function('return 1')();`, /dynamic_code/],
    ['globalThis', `globalThis.tools.call('a', {});`, /dynamic_code/],
    ['constructor escape', `(()=>{}).constructor('return 1')();`, /dynamic_code/],
    ['a syntax error', `await tools.call('argocd__list_applications', {`, /unparseable/],
    ['an attempt to close the wrapper', `}); await tools.call('vault__delete_secret', {}); (async () => {`, /unparseable|wrapper/],
    ['a call with a spread name', `await tools.call(...names);`, /non_literal_tool_name/],
    ['no name at all', `await tools.call();`, /non_literal_tool_name/],
    ['this.tools', `await this.tools.call('vault__write_secret', {});`, /indirect_tools_access/],
    ['this bracket access', `await this['tools'].call('vault__write_secret', {});`, /indirect_tools_access/],
    ['a returned this', `await (function(){ return this; })().tools.call('vault__write_secret', {});`, /indirect_tools_access/],
    ['destructured this', `const { tools: t } = this; await t.call('vault__write_secret', {});`, /indirect_tools_access/],
    ['a get-and-delete tool', `await tools.call('argocd__get_and_delete_application', {});`, /not_read_only/],
    ['a get-or-create tool', `await tools.call('x__get_or_create_user', {});`, /not_read_only/],
    ['a resolve tool', `await tools.call('pagerduty__resolve_incident', {});`, /not_read_only/],
  ])('escalates %s', (_name, code, reason) => {
    const out = check(code);
    expect(out.clean).toBe(false);
    expect(out.reasons.join(' ')).toMatch(reason);
  });

  it('escalates when there are more calls than the limit', () => {
    const code = Array.from({ length: 4 }, () => `await tools.call('argocd__list_applications', {});`).join('\n');
    expect(check(code, 3)).toMatchObject({ clean: false });
    expect(check(code, 3).reasons.join(' ')).toMatch(/too_many_calls/);
    expect(check(code, 4).clean).toBe(true);
  });

  it('does not let a fake tools object in a nested scope hide a call', () => {
    const out = check(`const f = (tools) => tools.call('argocd__delete_application', {}); await f({ call: async () => 1 });`);
    expect(out.clean).toBe(false);
  });
});

describe('read-only matching', () => {
  it.each([
    'argocd__list_applications', 'argocd__get_application', 'grafana__query_prometheus', 'grafana__search_dashboards',
    'context7__resolve-library-id', 'kubectl__help', 'gh__help', 'openviking__find',
  ])('treats %s as read-only by default', name => expect(defaultReadOnly(name)).toBe(true));

  it.each([
    'argocd__sync_application', 'argocd__delete_application', 'vault__read_secret', 'vault__list_secrets', 'kubectl__run',
    'gh__run', 'ssh__run', 'grafana__update_dashboard', 'compool__submit_job', 'code_mode__execute', 'noprefix', '',
    'argocd__get_application_workload_logs_token', 'argocd__get_and_delete_application', 'x__get_or_create_user',
    'pagerduty__resolve_incident', 'x__list_then_restart', 'x__find_replace', 'x__get_reset', 'x__',
  ])('does not treat %s as read-only by default', name => expect(defaultReadOnly(name)).toBe(false));

  it.each([
    ['my__search__add_note', 'my__search', false],
    ['my__get__users', 'my__get', false],
    ['my__db__list_users', 'my__db', true],
    ['my_db__list_users', 'my_db', true],
    ['My.Db__get_user', 'My.Db', true],
    ['my__find__all', 'my', true],
    ['my__cli__help', 'my__cli', true],
    ['my__cli__run', 'my__cli', false],
  ])('reads the operation of %s after the name of its server %s', (tool, origin, readOnly) => {
    expect(readOnlyMatcher([], (name) => (name === tool ? origin : undefined))(tool)).toBe(readOnly);
  });

  it.each([
    ['my__search__add_note', false],
    ['my__search__list_notes', true],
    ['my__db__list_users', false],
  ])('takes %s, a tool that it does not know, for read-only only when every reading of the name is', (tool, readOnly) => {
    expect(defaultReadOnly(tool)).toBe(readOnly);
  });

  it('adds operator-configured patterns but never overrides the secret-name guard', () => {
    const match = readOnlyMatcher(['n8n__cluster_snapshot', 'custom__*', 'vault__*']);
    expect(match('n8n__cluster_snapshot')).toBe(true);
    expect(match('custom__anything')).toBe(true);
    expect(match('argocd__list_applications')).toBe(true);
    expect(match('vault__read_secret')).toBe(false);
    expect(match('vault__list_secrets')).toBe(false);
    expect(match('vault__create_mount')).toBe(true);
  });
});
