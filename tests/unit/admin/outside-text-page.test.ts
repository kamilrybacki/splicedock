import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { ADMIN_SESSION_COOKIE } from '../../../src/services/admin/adapters/fastify/auth.js';
import type { OutsideTextPort, OutsideTextServer, OutsideTextTool } from '../../../src/services/admin/adapters/fastify/routes/outside-text.js';
import { registerWebUiRoutes } from '../../../src/services/admin/adapters/fastify/web.js';
import { aboutTools, renderOutsideTextPanel } from '../../../src/services/admin/adapters/fastify/web/pages/outside-text.js';
import type { WebUiOptions } from '../../../src/services/admin/adapters/fastify/web/types.js';

const TOKEN = 'outside-text-placeholder';
const DAY = 86_400_000;
const NOW = 100 * DAY;
const tool = (name: string, more: Partial<OutsideTextTool> = {}): OutsideTextTool => ({ name, changes: false, approved: true, contradicts: false, ...more });
const server = (name: string, more: Partial<OutsideTextServer> = {}): OutsideTextServer => ({
  name, subjectKey: `mcp_proxy:${name}`, subjectDigest: 'd', outsideText: true, configured: false, updatedAt: NOW - 3 * DAY, updatedBy: 'ana',
  tools: [tool('read'), tool('write', { changes: true })], ...more,
});
const text = (html: string): string => html.replace(/<script>.*<\/script>/su, '').replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ');
const render = (more: Partial<Parameters<typeof renderOutsideTextPanel>[0]> = {}): string => renderOutsideTextPanel({ mode: 'counting', counts: [], servers: [], ...more }, NOW);

describe('the panel for changes after text from outside', () => {
  it('says what happens now, and what came after such a text', () => {
    expect(text(render())).toContain('is counted here and runs');
    expect(text(render({ mode: 'off' }))).toContain('guard is off');
    expect(text(render({ mode: 'off' }))).toContain('would be counted here. MCP guard is switched off');
    expect(text(render())).toContain('There was no such call in the last 30 days. MCP servers No server has been seen yet.');
    const counts = [
      { source: 'mail', tool: 'files__write', kind: 'counted' as const, calls: 1200 }, { source: 'gh', tool: 'gh__run', kind: 'held' as const, calls: 1 }, { source: 'mail', tool: 'files__write', kind: 'script' as const, calls: 1 },
      ...Array.from({ length: 7 }, (_, i) => ({ source: 'web', tool: `t${i}`, kind: 'held' as const, calls: 1 })),
    ];
    const page = text(render({ mode: 'holding', counts }));
    expect(page).toContain('waiting is on');
    expect(page).toContain('waits under Approvals');
    expect(page).toContain('files__write after text from mail 1,200 calls would have waited gh__run after text from gh 1 call waited for a person files__write after text from mail 1 call ran in a script that had read the text itself');
    expect(page).toContain('2 more with fewer calls.');
  });

  it('puts servers first about which nobody has said anything', () => {
    const html = render({ servers: [server('a'), server('c', { outsideText: null }), server('b', { outsideText: false }), server('d', { outsideText: null })] });
    expect([...html.matchAll(/<details id="tools-of-(\w)"/gu)].map(([, name]) => name)).toEqual(['c', 'd', 'a', 'b']);
    expect(text(html)).toContain('c 1 of 2 tools change something not answered');
    expect(text(html)).toContain('Nobody has said yet. Until then it counts as a yes.');
    expect(html).toMatch(/name="outside-a" value="yes" checked/u);
    expect(html).toMatch(/name="outside-b" value="no" checked/u);
    expect(html).not.toMatch(/name="outside-c" value="\w+" checked/u);
  });

  it('shows what is new and what contradicts itself, until a person has said something', () => {
    const fresh = render({ servers: [server('a', { tools: [tool('read'), tool('drop', { changes: true, approved: false, contradicts: true, says: 'reads' })] })] });
    expect(text(fresh)).toContain('text from outside 1 new contradiction');
    expect(text(fresh)).toContain('drop new says it only reads');
    expect(text(fresh)).toContain('1 tool is new since the last answer of ana 3 d ago.');
    expect(fresh).toMatch(/data-outside-tool="drop" checked/u);
    expect(fresh).toMatch(/data-outside-tool="read">/u);
    const known = text(render({ servers: [server('a', { tools: [tool('drop', { changes: true, contradicts: true, says: 'reads' })] })] }));
    expect(known).toContain('drop says it only reads');
    expect(known).toContain('Confirmed by ana 3 d ago.');
    expect(known).not.toContain('contradiction');
    const first = text(render({ servers: [server('a', { updatedBy: null, tools: [tool('read', { approved: false })] })] }));
    expect(first).toContain('Nobody has confirmed this list. ');
    expect(first).not.toMatch(/\bnew\b/u);
  });

  it('says that a guess is not enough while changes are held', () => {
    const page = (approved: boolean[]): string => text(render({ mode: 'holding', servers: [server('a', { updatedBy: approved.includes(true) ? 'ana' : null, tools: approved.map((is, i) => tool(`t${i}`, { approved: is })) })] }));
    expect(page([false, false])).toContain('Nobody has confirmed this list. Until then each of its tools counts as a change.');
    expect(page([true, false])).toContain('1 tool is new since the last answer of ana 3 d ago and counts as a change until you save.');
    expect(page([true, false, false])).toContain('2 tools are new since the last answer of ana 3 d ago and count as a change until you save.');
    expect(page([true])).toContain('Confirmed by ana 3 d ago.');
  });

  it('asks no question that the configuration has answered', () => {
    const html = render({ servers: [server('a', { configured: true, outsideText: false })] });
    expect(text(html)).toContain('The configuration says that it returns no text that others have written');
    expect(html).not.toContain('type="radio"');
  });

  it('shows names as text and nothing else', () => {
    const name = '"><script>x</script>\u202e';
    const html = render({ servers: [server(name, { updatedBy: name, tools: [tool(name)] })], counts: [{ source: name, tool: name, kind: 'counted', calls: 1 }] });
    expect(html).not.toContain('<script>x');
    expect(html).toContain('data-outside-tool="&quot;&gt;&lt;script&gt;x&lt;/script&gt;\u202e"');
    expect(html).toContain('&quot;&gt;&lt;script&gt;x&lt;/script&gt; </span>');
  });

  it('says so when nothing could be read', () => {
    expect(text(renderOutsideTextPanel(undefined, NOW))).toContain('Could not read which tools change something.');
  });

  it('tells whoever approves a server what the approval confirms', () => {
    expect(aboutTools(undefined)).toBe('');
    expect(aboutTools(server('a', { tools: [] }))).toBe('');
    expect(text(aboutTools(server('a b')))).toBe(' 1 of 2 tools change something. Look at the list before you approve, because that confirms it. ');
    expect(aboutTools(server('a b'))).toContain('href="#tools-of-a%20b"');
    expect(text(aboutTools(server('a', { outsideText: null })))).toContain('Nobody has said yet whether it returns text that others have written.');
  });
});

describe('the Guard page with text from outside', () => {
  let app: ReturnType<typeof Fastify> | undefined;
  afterEach(async () => { await app?.close(); app = undefined; });
  const port = (more: Partial<OutsideTextPort> = {}): OutsideTextPort => ({ mode: async () => 'counting', servers: async () => [server('mail')], counts: async () => [], answer: async () => 'saved', ...more });

  async function build(outsideText: OutsideTextPort | undefined, more: Partial<WebUiOptions> = {}) {
    app = Fastify({ logger: false });
    registerWebUiRoutes(app, {
      expectedToken: TOKEN, tokenEnv: 'X', snapshot: async () => ({ policies: [], recent_denies: [], metrics: [] }), detail: async () => null, auditList: async () => [], metricsList: async () => [],
      approvalsList: async () => [], approvalDetail: async () => null, ...(outsideText ? { outsideText } : {}), ...more,
    } as unknown as WebUiOptions);
    await app.ready();
    return app;
  }
  const headers = { cookie: `${ADMIN_SESSION_COOKIE}=${TOKEN}` };
  const page = async (a: NonNullable<typeof app>): Promise<string> => (await a.inject({ method: 'GET', url: '/admin/dockwatch', headers })).body;
  const post = async (a: NonNullable<typeof app>, payload: object, more: Record<string, string> = { ...headers, 'x-splicedock-csrf': '1' }) =>
    await a.inject({ method: 'POST', url: '/admin/dockwatch/outside-text', headers: more, payload });
  const body = { subject_key: 'mcp_proxy:mail', subject_digest: 'd', changing: ['write'], outside_text: false };

  it('has the panel, also when no threat source is used, and not without MCP Guard', async () => {
    expect(await page(await build(port()))).toContain('id="tools-of-mail"');
    await app?.close();
    const off = { dockwatch: { maxAgeMs: 1, sources: async () => [] }, featureToggles: { list: async () => [{ key: 'dockwatch.enforcement', label: '', description: '', enabled: false, available: true, updatedAt: null, updatedBy: null }], set: async () => ({ ok: true as const }) } };
    const html = await page(await build(port(), off));
    expect(html).toContain('Dockwatch enforcement is off');
    expect(html).toContain('id="tools-of-mail"');
    await app?.close();
    expect(await page(await build(undefined))).not.toContain('Changes after text from outside');
  });

  it('has a note at a server that waits, if it is about the same version', async () => {
    const review = { subjectKey: 'mcp_proxy:mail', subjectDigest: 'd', findingsDigest: 'f', findingsJson: null, createdAt: 1 };
    const waiting = (subjectDigest: string) => ({ dockwatch: { maxAgeMs: 1, sources: async () => [] }, mcpReviews: { listPending: async () => [{ ...review, subjectDigest }], decide: async () => ({ outcome: 'requested' as const }) } });
    expect(await page(await build(port(), waiting('d')))).toContain('before you approve, because that confirms it');
    await app?.close();
    expect(await page(await build(port(), waiting('other')))).not.toContain('before you approve, because that confirms it');
  });

  it('stays when the list cannot be read, and keeps the reason for the log', async () => {
    const html = await page(await build(port({ servers: async () => { throw new Error('db password=hunter2'); } })));
    expect(html).toContain('Could not read which tools change something.');
    expect(html).not.toContain('hunter2');
  });

  it('saves the answers of whoever is signed in', async () => {
    const answer = vi.fn(async () => 'saved' as const);
    const a = await build(port({ answer }));
    expect((await post(a, body)).json()).toEqual({ ok: true });
    expect(answer).toHaveBeenCalledWith({ subjectKey: 'mcp_proxy:mail', subjectDigest: 'd', changing: ['write'], outsideText: false, by: 'admin' });
    expect((await post(a, body, {})).statusCode).toBe(302);
    expect((await post(a, body, headers)).statusCode).toBe(403);
    expect((await post(a, { ...body, by: 'eve' })).statusCode).toBe(400);
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it('says why an answer was not saved', async () => {
    const stale = await post(await build(port({ answer: async () => 'stale' })), body);
    expect([stale.statusCode, stale.json().error.message]).toEqual([409, 'The server has changed since its tools were listed. List them again.']);
    await app?.close();
    const failed = await post(await build(port({ answer: async () => { throw new Error('db password=hunter2'); } })), body);
    expect([failed.statusCode, failed.json().error.message]).toEqual([500, 'Could not save the answers.']);
  });
});
