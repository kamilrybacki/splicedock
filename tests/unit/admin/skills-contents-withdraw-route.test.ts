import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { ADMIN_SESSION_COOKIE, CSRF_HEADER, buildAdminTokenSet } from '../../../src/services/admin/adapters/fastify/auth.js';
import { registerWebUiRoutes } from '../../../src/services/admin/adapters/fastify/web.js';
import type {
  SkillsContentsListOutcome,
  SkillsContentsPort,
  SkillsContentsReadOutcome,
  SkillsWithdrawOutcome,
  SkillsWithdrawPort,
  WebUiOptions,
} from '../../../src/services/admin/adapters/fastify/web/types.js';

const TOKEN = 'skills-contents-placeholder';
const cookie = `${ADMIN_SESSION_COOKIE}=${TOKEN}`;
let app: ReturnType<typeof Fastify> | undefined;

const LIST_OK: SkillsContentsListOutcome = { ok: true, path: 'alpha', files: [{ path: 'SKILL.md', size: 4 }], more: 0 };
const READ_OK: SkillsContentsReadOutcome = { ok: true, path: 'alpha', file: 'SKILL.md', kind: 'text', size: 4, text: '# hi' };
const WD_OK: SkillsWithdrawOutcome = { ok: true, name: 'alpha', trashEntry: 'alpha.20261212T000000Z', state: 'withdrawn' };

function contentsPort(list: SkillsContentsListOutcome = LIST_OK, read: SkillsContentsReadOutcome = READ_OK) {
  const listFn = vi.fn<(path: string) => Promise<SkillsContentsListOutcome>>(async () => list);
  const readFn = vi.fn<(path: string, file: string) => Promise<SkillsContentsReadOutcome>>(async () => read);
  const value: SkillsContentsPort = { list: listFn, read: readFn };
  return { listFn, readFn, value };
}

function withdrawPort(outcome: SkillsWithdrawOutcome = WD_OK) {
  const withdraw = vi.fn<(name: string) => Promise<SkillsWithdrawOutcome>>(async () => outcome);
  const value: SkillsWithdrawPort = { withdraw, withdrawable: async () => ['alpha'] };
  return { withdraw, value };
}

async function build(extra: Partial<WebUiOptions> = {}, withRateLimit = false) {
  app = Fastify({ logger: false });
  if (withRateLimit) await app.register(rateLimit, { max: 500, timeWindow: '1 minute' });
  registerWebUiRoutes(app, {
    expectedToken: TOKEN,
    snapshot: async () => ({ policies: [], recent_denies: [], metrics: [] }),
    detail: async () => null,
    auditList: async () => [],
    metricsList: async () => [],
    approvalsList: async () => [],
    approvalDetail: async () => null,
    ...extra,
  } as unknown as WebUiOptions);
  await app.ready();
  return app;
}

const get = (a: NonNullable<typeof app>, url: string, headers: Record<string, string> = { cookie }) =>
  a.inject({ method: 'GET', url, headers });

const post = (a: NonNullable<typeof app>, payload: unknown, headers: Record<string, string> = { cookie, [CSRF_HEADER]: '1' }) =>
  a.inject({
    method: 'POST',
    url: '/admin/skills/withdraw',
    headers: { 'content-type': 'application/json', ...headers },
    payload: JSON.stringify(payload),
  });

afterEach(async () => { await app?.close(); app = undefined; });

describe('GET /admin/skills/files', () => {
  it('is 404 when the contents port is not wired', async () => {
    const a = await build();
    expect((await get(a, '/admin/skills/files?path=alpha')).statusCode).toBe(404);
  });

  it('redirects without a session and never lists', async () => {
    const { listFn, value } = contentsPort();
    const a = await build({ skillsContents: value });
    expect((await get(a, '/admin/skills/files?path=alpha', {})).statusCode).toBe(302);
    expect(listFn).not.toHaveBeenCalled();
  });

  it('returns the listing, uncached', async () => {
    const { listFn, value } = contentsPort();
    const a = await build({ skillsContents: value });
    const res = await get(a, '/admin/skills/files?path=alpha');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(LIST_OK);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(listFn).toHaveBeenCalledWith('alpha');
  });

  it.each([
    ['missing path', '/admin/skills/files'],
    ['empty path', '/admin/skills/files?path='],
    ['stray key', '/admin/skills/files?path=alpha&x=1'],
    ['oversized path', `/admin/skills/files?path=${'a'.repeat(600)}`],
  ])('rejects a malformed query: %s', async (_label, url) => {
    const { listFn, value } = contentsPort();
    const a = await build({ skillsContents: value });
    const res = await get(a, url);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('invalid_request');
    expect(listFn).not.toHaveBeenCalled();
  });

  it('maps a service failure to its status and an error envelope', async () => {
    const { value } = contentsPort({ ok: false, status: 404, code: 'not_found', message: 'Skill not found' });
    const a = await build({ skillsContents: value });
    const res = await get(a, '/admin/skills/files?path=ghost');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ ok: false, error: { code: 'not_found', message: 'Skill not found' } });
  });

  it('returns a generic 500 and leaks nothing when the port throws', async () => {
    const value: SkillsContentsPort = {
      list: async () => { throw new Error('ENOENT /secret/path'); },
      read: async () => READ_OK,
    };
    const a = await build({ skillsContents: value });
    const res = await get(a, '/admin/skills/files?path=alpha');
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ ok: false, error: { code: 'contents_failed', message: 'Could not read skill contents' } });
    expect(res.body).not.toContain('secret');
  });
});

describe('GET /admin/skills/file', () => {
  it('redirects without a session and never reads', async () => {
    const { readFn, value } = contentsPort();
    const a = await build({ skillsContents: value });
    expect((await get(a, '/admin/skills/file?path=alpha&file=SKILL.md', {})).statusCode).toBe(302);
    expect(readFn).not.toHaveBeenCalled();
  });

  it('returns the file, uncached, and forwards path and file', async () => {
    const { readFn, value } = contentsPort();
    const a = await build({ skillsContents: value });
    const res = await get(a, '/admin/skills/file?path=alpha&file=docs%2Fa%20b.md');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(READ_OK);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(readFn).toHaveBeenCalledWith('alpha', 'docs/a b.md');
  });

  it.each([
    ['missing file', '/admin/skills/file?path=alpha'],
    ['missing path', '/admin/skills/file?file=SKILL.md'],
    ['stray key', '/admin/skills/file?path=alpha&file=SKILL.md&x=1'],
  ])('rejects a malformed query: %s', async (_label, url) => {
    const { readFn, value } = contentsPort();
    const a = await build({ skillsContents: value });
    expect((await get(a, url)).statusCode).toBe(400);
    expect(readFn).not.toHaveBeenCalled();
  });

  it('maps an integrity failure to its status without detail', async () => {
    const { value } = contentsPort(LIST_OK, { ok: false, status: 409, code: 'integrity', message: 'File changed on disk' });
    const a = await build({ skillsContents: value });
    const res = await get(a, '/admin/skills/file?path=alpha&file=SKILL.md');
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('integrity');
  });

  it('returns a generic 500 when the port throws', async () => {
    const value: SkillsContentsPort = {
      list: async () => LIST_OK,
      read: async () => { throw new Error('boom /secret'); },
    };
    const a = await build({ skillsContents: value });
    const res = await get(a, '/admin/skills/file?path=alpha&file=SKILL.md');
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('secret');
  });
});

describe('POST /admin/skills/withdraw', () => {
  it('is 404 when withdraw is not wired', async () => {
    const a = await build();
    expect((await post(a, { name: 'alpha' })).statusCode).toBe(404);
  });

  it('redirects without a session and never withdraws', async () => {
    const { withdraw, value } = withdrawPort();
    const a = await build({ skillsWithdraw: value });
    expect((await post(a, { name: 'alpha' }, { [CSRF_HEADER]: '1' })).statusCode).toBe(302);
    expect(withdraw).not.toHaveBeenCalled();
  });

  it('rejects a session request without the CSRF header', async () => {
    const { withdraw, value } = withdrawPort();
    const a = await build({ skillsWithdraw: value });
    const res = await post(a, { name: 'alpha' }, { cookie });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: { code: 'csrf', message: 'Missing CSRF header' } });
    expect(withdraw).not.toHaveBeenCalled();
  });

  it('withdraws, publishes the invalidation and reports the outcome', async () => {
    const { withdraw, value } = withdrawPort();
    const publish = vi.fn(async () => undefined);
    const a = await build({ skillsWithdraw: value, invalidation: { publish } });
    const res = await post(a, { name: 'alpha' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(WD_OK);
    expect(withdraw).toHaveBeenCalledWith('alpha');
    expect(publish).toHaveBeenCalledWith('skills');
  });

  it('still succeeds when publishing to sibling replicas fails', async () => {
    const { value } = withdrawPort();
    const a = await build({ skillsWithdraw: value, invalidation: { publish: async () => { throw new Error('bus down'); } } });
    expect((await post(a, { name: 'alpha' })).statusCode).toBe(200);
  });

  it('maps a failure to its status and an error envelope, without publishing', async () => {
    const { value } = withdrawPort({ ok: false, status: 409, code: 'not_withdrawable', message: 'not removable here' });
    const publish = vi.fn(async () => undefined);
    const a = await build({ skillsWithdraw: value, invalidation: { publish } });
    const res = await post(a, { name: 'alpha' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ ok: false, error: { code: 'not_withdrawable', message: 'not removable here' } });
    expect(publish).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown key', { name: 'alpha', dir: '/etc' }],
    ['missing name', {}],
    ['empty name', { name: '' }],
    ['non-string name', { name: 1 }],
    ['oversized name', { name: 'a'.repeat(300) }],
  ])('rejects a malformed body: %s', async (_label, payload) => {
    const { withdraw, value } = withdrawPort();
    const a = await build({ skillsWithdraw: value });
    const res = await post(a, payload);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('invalid_request');
    expect(withdraw).not.toHaveBeenCalled();
  });

  it('returns a generic 500 and leaks nothing when withdraw throws', async () => {
    const withdraw = vi.fn(async () => { throw new Error('EACCES /secret/path'); });
    const publish = vi.fn(async () => undefined);
    const a = await build({ skillsWithdraw: { withdraw, withdrawable: async () => [] }, invalidation: { publish } });
    const res = await post(a, { name: 'alpha' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ ok: false, error: { code: 'withdraw_failed', message: 'Skill withdraw failed' } });
    expect(res.body).not.toContain('secret');
    expect(publish).not.toHaveBeenCalled();
  });

  it('is rate limited: the 11th withdraw within a minute gets 429', async () => {
    const { withdraw, value } = withdrawPort();
    const a = await build({ skillsWithdraw: value }, true);
    for (let i = 0; i < 10; i += 1) expect((await post(a, { name: 'alpha' })).statusCode).toBe(200);
    expect((await post(a, { name: 'alpha' })).statusCode).toBe(429);
    expect(withdraw).toHaveBeenCalledTimes(10);
  });

  it('audits actor, name and trash entry but never the token', async () => {
    const NAMED = 'named-withdraw-token-placeholder';
    const { value } = withdrawPort();
    const a = await build({ skillsWithdraw: value, tokens: buildAdminTokenSet(TOKEN, [{ name: 'ci-bot', token: NAMED }]) });
    const { logger } = await import('../../../src/common/logger.js');
    const spy = vi.spyOn(logger, 'info').mockImplementation((() => undefined) as never);
    try {
      await post(a, { name: 'alpha' }, { cookie: `${ADMIN_SESSION_COOKIE}=${NAMED}`, [CSRF_HEADER]: '1' });
      const requested = spy.mock.calls.find(c => c[0] === 'Skills withdraw requested');
      expect(requested?.[1]).toEqual({ actor: 'ci-bot', name: 'alpha' });
      const done = spy.mock.calls.find(c => c[0] === 'Skills withdraw completed');
      expect(done?.[1]).toEqual({ actor: 'ci-bot', name: 'alpha', trashEntry: WD_OK.ok ? WD_OK.trashEntry : '', state: 'withdrawn' });
      expect(JSON.stringify(spy.mock.calls)).not.toContain(NAMED);
    } finally {
      spy.mockRestore();
    }
  });
});
