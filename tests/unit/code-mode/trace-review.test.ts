import { describe, expect, it, vi } from 'vitest';
import type { JudgeConfig, JudgeVerdict } from '../../../src/services/code-mode/judge.js';
import type { TraceEntry } from '../../../src/services/code-mode/preflight.js';
import { readOnlyMatcher } from '../../../src/services/code-mode/static-check.js';
import { checkTrace, createTraceJudge, createTraceReviewer, serialiseTrace } from '../../../src/services/code-mode/trace-review.js';
import { createTraceReviewSlot } from '../../../src/create-hooks.js';

const config: JudgeConfig = { mode: 'enforce', baseUrl: 'https://llm.example.com/v1', model: 'm', apiKey: 'sk-test-secret', timeoutMs: 1000, maxScriptChars: 2000, profiles: undefined };
const isReadOnly = readOnlyMatcher([]);
const opts = { isReadOnly, maxEntries: 8 };

const get = (tool = 'grafana__query', url = 'https://grafana.internal/api/search?query=secret-term&token=abc'): TraceEntry =>
  ({ tool, method: 'GET', url, headers: {} }) as unknown as TraceEntry;
const post = (tool = 'grafana__create'): TraceEntry =>
  ({ tool, method: 'POST', url: 'https://grafana.internal/api/x', headers: {}, body: 'payload-secret' }) as unknown as TraceEntry;
const mcp = (tool: string, name: string, args: Record<string, unknown> = {}): TraceEntry =>
  ({ tool, driver: 'mcp_proxy', url: 'http://up', method: 'tools/call', params: { name, arguments: args } }) as unknown as TraceEntry;
const cli = (tool = 'gh__run'): TraceEntry =>
  ({ tool, driver: 'cli', command: 'gh', argv: ['pr', 'merge', 'tok-secret'], cwd: '/tmp' }) as unknown as TraceEntry;

describe('checkTrace', () => {
  it('accepts reads', () => {
    expect(checkTrace([get(), mcp('argocd__list_applications', 'list_applications')], opts)).toEqual({ clean: true, reasons: [] });
  });

  it('flags a non-GET http operation', () => {
    expect(checkTrace([post()], opts)).toEqual({ clean: false, reasons: ['http_write:grafana__create'] });
  });

  it('flags a proxied tool that is not provably read-only', () => {
    expect(checkTrace([mcp('argocd__delete_application', 'delete_application')], opts).reasons).toEqual(['not_read_only:argocd__delete_application']);
  });

  it('flags a read-looking wrapper that proxies a write', () => {
    expect(checkTrace([mcp('argocd__list_applications', 'delete_application')], opts).clean).toBe(false);
  });

  it('reads the operation of a proxied tool after the name of its server', () => {
    const known = { ...opts, isReadOnly: readOnlyMatcher([], () => 'my__search') };
    expect(checkTrace([mcp('my__search__list_notes', 'list_notes')], known).clean).toBe(true);
    expect(checkTrace([mcp('my__search__add_note', 'add_note')], known).reasons).toEqual(['not_read_only:my__search__add_note']);
  });

  it('never trusts a cli operation', () => {
    expect(checkTrace([cli()], opts).reasons).toEqual(['cli_operation:gh__run']);
  });

  it('flags too many operations', () => {
    const entries = Array.from({ length: 3 }, () => get());
    expect(checkTrace(entries, { ...opts, maxEntries: 2 }).reasons).toEqual(['too_many_operations:3>2']);
  });

  it('dedupes and caps reasons', () => {
    const entries = Array.from({ length: 30 }, (_, i) => post(`ns__write_${i}`));
    expect(checkTrace(entries, { ...opts, maxEntries: 100 }).reasons).toHaveLength(8);
    expect(checkTrace([post(), post()], opts).reasons).toHaveLength(1);
  });

  it('honours operator-listed read-only tools', () => {
    const entry = mcp('n8n__cluster_snapshot', 'cluster_snapshot');
    expect(checkTrace([entry], opts).clean).toBe(false);
    expect(checkTrace([entry], { ...opts, isReadOnly: readOnlyMatcher(['n8n__cluster_snapshot']) }).clean).toBe(true);
  });
});

describe('serialiseTrace', () => {
  it('keeps shape and destination but no values or credentials', () => {
    const out = serialiseTrace([
      get(),
      mcp('vault__read_secret', 'read_secret', { path: 'prod/db-password', token: 'sk-hidden' }),
      cli(),
    ]);
    expect(out).toContain('grafana.internal');
    expect(out).toContain('/api/search');
    expect(out).toContain('query');
    expect(out).toContain('read_secret');
    expect(out).toContain('"argument_names":["path","token"]');
    for (const leaked of ['secret-term', 'abc', 'prod/db-password', 'sk-hidden', 'tok-secret', 'payload-secret']) {
      expect(out).not.toContain(leaked);
    }
  });

  it('survives an unparseable url and clips long fields', () => {
    const out = serialiseTrace([get('t', 'not a url'), get('x'.repeat(500))]);
    expect(out).toContain('unparseable_url');
    expect(out).not.toContain('x'.repeat(250));
  });

  it('drops url userinfo', () => {
    expect(serialiseTrace([get('t', 'https://user:pw-secret@host.example/p')])).not.toContain('pw-secret');
  });
});

describe('createTraceJudge', () => {
  const reply = (verdict: string) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ verdict, reason: 'r' }) } }] }));

  it('sends the trace inside a nonce and returns the verdict', async () => {
    const fetchImpl = vi.fn(async () => reply('allow'));
    const out = await createTraceJudge(config, fetchImpl as unknown as typeof fetch)('[{"kind":"http"}]');
    expect(out.verdict).toBe('allow');
    const body = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, { body: string }])[1].body));
    expect(body.messages[1].content).toMatch(/^BEGIN_[0-9a-f]{32}\n\[\{"kind":"http"\}\]\nEND_[0-9a-f]{32}$/);
    expect(body.messages[0].content).toContain('untrusted DATA');
  });

  it('escalates an oversized trace without calling the model', async () => {
    const fetchImpl = vi.fn();
    const out = await createTraceJudge(config, fetchImpl as unknown as typeof fetch)('a'.repeat(2001));
    expect(out).toEqual({ verdict: 'escalate', reason: 'trace_too_large' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('fails closed on transport errors and malformed replies', async () => {
    const boom = (async () => { throw new Error('ECONNREFUSED sk-test-secret'); }) as unknown as typeof fetch;
    expect(await createTraceJudge(config, boom)('[]')).toEqual({ verdict: 'escalate', reason: 'judge_unavailable' });
    expect((await createTraceJudge(config, (async () => reply('deny')) as unknown as typeof fetch)('[]')).verdict).toBe('escalate');
  });
});

describe('createTraceReviewer', () => {
  const run = (cfg: JudgeConfig, verdict: JudgeVerdict | Error, entries: TraceEntry[]) => {
    const decision = vi.fn();
    const judge = vi.fn(async () => { if (verdict instanceof Error) throw verdict; return verdict; });
    const review = createTraceReviewer({ config: cfg, judge, decision });
    const rules = () => decision.mock.calls.map(([e]) => (e as { rule: string }).rule);
    return { review: () => review({ code: 'c', profile: 'p', requests: entries }, new AbortController().signal), judge, decision, rules };
  };
  const allow: JudgeVerdict = { verdict: 'allow', reason: 'ok' };
  const escalate: JudgeVerdict = { verdict: 'escalate', reason: 'odd' };

  it('authorises a clean trace the model allows', async () => {
    const t = run(config, allow, [get()]);
    expect(await t.review()).toBe(true);
    expect(t.decision).toHaveBeenCalledWith({ tool: 'code_mode__execute', profile: 'p', decision: 'allow', rule: 'trace_judge' });
  });

  it('refuses without calling the model when the trace is not provably read-only', async () => {
    const t = run(config, allow, [post()]);
    expect(await t.review()).toBe(false);
    expect(t.judge).not.toHaveBeenCalled();
    expect(t.rules()).toEqual(['trace_check']);
    expect(JSON.stringify(t.decision.mock.calls)).not.toContain('grafana__create');
  });

  it('refuses when the model escalates or throws', async () => {
    expect(await run(config, escalate, [get()]).review()).toBe(false);
    const t = run(config, new Error('bug'), [get()]);
    expect(await t.review()).toBe(false);
    expect(t.rules()).toEqual(['trace_judge']);
  });

  it('observe mode never refuses and records the disagreement', async () => {
    const t = run({ ...config, mode: 'observe' }, allow, [post()]);
    expect(await t.review()).toBe(true);
    expect(t.rules()).toEqual(['trace_check_observed', 'trace_judge_observed', 'trace_static_disagree']);
  });

  it('observe mode records an escalation without refusing', async () => {
    const t = run({ ...config, mode: 'observe' }, escalate, [get()]);
    expect(await t.review()).toBe(true);
    expect(t.rules()).toEqual(['trace_judge_observed']);
  });

  it('a throwing decision callback does not change the outcome', async () => {
    const review = createTraceReviewer({ config, judge: async () => allow, decision: () => { throw new Error('metrics down'); } });
    expect(await review({ code: 'c', profile: 'p', requests: [get()] }, new AbortController().signal)).toBe(true);
  });
});

describe('createTraceReviewSlot', () => {
  it('is absent when the judge is off', () => {
    expect(createTraceReviewSlot(undefined).review).toBeUndefined();
  });

  it('refuses until a reviewer is bound, then delegates', async () => {
    const slot = createTraceReviewSlot(config);
    const input = { code: 'c', profile: 'p', requests: [get()] };
    const signal = new AbortController().signal;
    expect(await slot.review?.(input, signal)).toBe(false);
    slot.bind(async () => true);
    expect(await slot.review?.(input, signal)).toBe(true);
  });
});
