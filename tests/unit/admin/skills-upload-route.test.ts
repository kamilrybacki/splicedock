import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { ADMIN_SESSION_COOKIE, CSRF_HEADER, buildAdminTokenSet } from '../../../src/services/admin/adapters/fastify/auth.js';
import { registerWebUiRoutes } from '../../../src/services/admin/adapters/fastify/web.js';
import { bundleDigest } from '../../../src/services/admin/adapters/fastify/web/skills-upload-route.js';
import type {
  SkillsUploadBody,
  SkillsUploadOutcome,
  SkillsUploadPort,
  WebUiOptions,
} from '../../../src/services/admin/adapters/fastify/web/types.js';

const TOKEN = 'skills-upload-placeholder';
const cookie = `${ADMIN_SESSION_COOKIE}=${TOKEN}`;
const URL_PATH = '/admin/skills/upload';
let app: ReturnType<typeof Fastify> | undefined;

const OK: SkillsUploadOutcome = { ok: true, name: 'alpha', digest: `sha256:${'ab'.repeat(32)}`, verdict: 'clean', state: 'served' };
const BODY = { name: 'alpha', replace: false, files: [{ path: 'SKILL.md', b64: Buffer.from('# hi').toString('base64') }] };

function port(outcome: SkillsUploadOutcome = OK, bodyLimit = 1_000_000) {
  const upload = vi.fn<(body: SkillsUploadBody) => Promise<SkillsUploadOutcome>>(async () => outcome);
  const value: SkillsUploadPort = { bodyLimit, limits: { maxFiles: 10, maxTotalBytes: 1000 }, upload };
  return { upload, value };
}

async function build(extra: Partial<WebUiOptions> = {}, withRateLimit = false) {
  app = Fastify({ logger: false });
  if (withRateLimit) await app.register(rateLimit, { max: 120, timeWindow: '1 minute' });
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

const post = (a: NonNullable<typeof app>, payload: unknown, headers: Record<string, string> = { cookie, [CSRF_HEADER]: '1' }) =>
  a.inject({ method: 'POST', url: URL_PATH, headers: { 'content-type': 'application/json', ...headers }, payload: JSON.stringify(payload) });

afterEach(async () => { await app?.close(); app = undefined; });

describe('POST /admin/skills/upload', () => {
  it('is not registered (404) when upload is disabled', async () => {
    const a = await build();
    expect((await post(a, BODY)).statusCode).toBe(404);
  });

  it('redirects without a session and never calls upload', async () => {
    const { upload, value } = port();
    const a = await build({ skillsUpload: value });
    const res = await post(a, BODY, { [CSRF_HEADER]: '1' });
    expect(res.statusCode).toBe(302);
    expect(upload).not.toHaveBeenCalled();
  });

  it('rejects a session request without the CSRF header', async () => {
    const { upload, value } = port();
    const a = await build({ skillsUpload: value });
    const res = await post(a, BODY, { cookie });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: { code: 'csrf', message: 'Missing CSRF header' } });
    expect(upload).not.toHaveBeenCalled();
  });

  it('does not parse an oversized body for an unauthenticated caller', async () => {
    const { upload, value } = port(OK, 200);
    const a = await build({ skillsUpload: value });
    const res = await post(a, { ...BODY, files: [{ path: 'SKILL.md', b64: 'A'.repeat(5000) }] }, {});
    expect(res.statusCode).toBe(302);
    expect(upload).not.toHaveBeenCalled();
  });

  it('forwards the validated body, publishes the invalidation and reports the outcome', async () => {
    const { upload, value } = port();
    const publish = vi.fn(async () => undefined);
    const a = await build({ skillsUpload: value, invalidation: { publish } });
    const res = await post(a, { ...BODY, replace: true });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(OK);
    expect(upload).toHaveBeenCalledWith({ ...BODY, replace: true });
    expect(publish).toHaveBeenCalledWith('skills');
  });

  it('defaults replace to false', async () => {
    const { upload, value } = port();
    const a = await build({ skillsUpload: value });
    await post(a, { name: 'alpha', files: BODY.files });
    expect(upload).toHaveBeenCalledWith(expect.objectContaining({ replace: false }));
  });

  it('still succeeds when publishing to sibling replicas fails', async () => {
    const { value } = port();
    const a = await build({ skillsUpload: value, invalidation: { publish: async () => { throw new Error('bus down'); } } });
    expect((await post(a, BODY)).statusCode).toBe(200);
  });

  it('reports a refresh failure as success and still publishes', async () => {
    const { value } = port({ ...OK, state: 'unknown', refreshFailed: true } as SkillsUploadOutcome);
    const publish = vi.fn(async () => undefined);
    const a = await build({ skillsUpload: value, invalidation: { publish } });
    const res = await post(a, BODY);
    expect(res.statusCode).toBe(200);
    expect(res.json().refreshFailed).toBe(true);
    expect(publish).toHaveBeenCalledWith('skills');
  });

  it('maps a 409 collision to the status and an error envelope, without publishing', async () => {
    const { value } = port({ ok: false, status: 409, code: 'exists', message: 'skill already exists' });
    const publish = vi.fn(async () => undefined);
    const a = await build({ skillsUpload: value, invalidation: { publish } });
    const res = await post(a, BODY);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ ok: false, error: { code: 'exists', message: 'skill already exists' } });
    expect(publish).not.toHaveBeenCalled();
  });

  it('returns scanner findings on a 422', async () => {
    const findings = [{ ruleId: 'remote-shell', severity: 'critical', file: 'SKILL.md', line: 3, excerpt: 'curl x | sh' }];
    const { value } = port({ ok: false, status: 422, code: 'dangerous', message: 'refused', findings });
    const a = await build({ skillsUpload: value });
    const res = await post(a, BODY);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.findings).toEqual(findings);
  });

  it('rejects a stray mode key on a file (strict shape) without calling upload', async () => {
    const { upload, value } = port();
    const a = await build({ skillsUpload: value });
    const res = await post(a, { ...BODY, files: [{ ...BODY.files[0], mode: 511 }] });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('invalid_request');
    expect(upload).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown top-level key', { ...BODY, dir: '/etc' }],
    ['missing name', { files: BODY.files }],
    ['non-array files', { ...BODY, files: 'x' }],
    ['non-boolean replace', { ...BODY, replace: 'yes' }],
    ['non-string b64', { ...BODY, files: [{ path: 'SKILL.md', b64: 1 }] }],
  ])('rejects a malformed body: %s', async (_label, payload) => {
    const { upload, value } = port();
    const a = await build({ skillsUpload: value });
    const res = await post(a, payload);
    expect(res.statusCode).toBe(400);
    expect(upload).not.toHaveBeenCalled();
  });

  it('enforces the per-route body limit with 413', async () => {
    const { upload, value } = port(OK, 300);
    const a = await build({ skillsUpload: value });
    const res = await post(a, { ...BODY, files: [{ path: 'SKILL.md', b64: 'A'.repeat(2000) }] });
    expect(res.statusCode).toBe(413);
    expect(upload).not.toHaveBeenCalled();
  });

  it('returns a generic 500 and leaks nothing when upload throws', async () => {
    const upload = vi.fn(async () => { throw new Error('ENOENT /secret/path token=abc'); });
    const publish = vi.fn(async () => undefined);
    const a = await build({ skillsUpload: { bodyLimit: 1e6, limits: { maxFiles: 1, maxTotalBytes: 1 }, upload }, invalidation: { publish } });
    const res = await post(a, BODY);
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ ok: false, error: { code: 'upload_failed', message: 'Skill upload failed' } });
    expect(res.body).not.toContain('secret');
    expect(publish).not.toHaveBeenCalled();
  });

  it('is rate limited: the 11th upload within a minute gets 429', async () => {
    const { upload, value } = port();
    const a = await build({ skillsUpload: value }, true);
    for (let i = 0; i < 10; i += 1) expect((await post(a, BODY)).statusCode).toBe(200);
    expect((await post(a, BODY)).statusCode).toBe(429);
    expect(upload).toHaveBeenCalledTimes(10);
  });

  it('audits actor, name, digest and replace but never the token', async () => {
    const NAMED = 'named-upload-token-placeholder';
    const { value } = port();
    const a = await build({ skillsUpload: value, tokens: buildAdminTokenSet(TOKEN, [{ name: 'ci-bot', token: NAMED }]) });
    const { logger } = await import('../../../src/common/logger.js');
    const spy = vi.spyOn(logger, 'info').mockImplementation((() => undefined) as never);
    try {
      await post(a, { ...BODY, replace: true }, { cookie: `${ADMIN_SESSION_COOKIE}=${NAMED}`, [CSRF_HEADER]: '1' });
      const audit = spy.mock.calls.find(c => c[0] === 'Skills upload requested');
      expect(audit?.[1]).toEqual({ actor: 'ci-bot', name: 'alpha', digest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/), replace: true });
      expect(JSON.stringify(spy.mock.calls)).not.toContain(NAMED);
    } finally {
      spy.mockRestore();
    }
  });

  it('treats an invalid session cookie as unauthenticated and never calls upload', async () => {
    const { upload, value } = port();
    const a = await build({ skillsUpload: value });
    const res = await post(a, BODY, { cookie: `${ADMIN_SESSION_COOKIE}=not-a-real-token`, [CSRF_HEADER]: '1' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/admin/login');
    expect(upload).not.toHaveBeenCalled();
  });

  it('attributes an Authelia-bypass upload (no cookie) to the "authelia" actor', async () => {
    const SECRET = 'authelia-bypass-placeholder';
    const { upload, value } = port();
    const a = await build({ skillsUpload: value, autheliaBypassSecret: SECRET });
    const { logger } = await import('../../../src/common/logger.js');
    const spy = vi.spyOn(logger, 'info').mockImplementation((() => undefined) as never);
    try {
      const res = await post(a, BODY, { 'x-splicedock-authelia': SECRET, [CSRF_HEADER]: '1' });
      expect(res.statusCode).toBe(200);
      expect(upload).toHaveBeenCalledTimes(1);
      const audit = spy.mock.calls.find(c => c[0] === 'Skills upload requested');
      expect((audit?.[1] as { actor: string }).actor).toBe('authelia');
    } finally {
      spy.mockRestore();
    }
  });

  it('maps a 503 (read-only skills dir) to the status and error envelope', async () => {
    const { value } = port({ ok: false, status: 503, code: 'read_only', message: 'Skills directory is read-only' });
    const publish = vi.fn(async () => undefined);
    const a = await build({ skillsUpload: value, invalidation: { publish } });
    const res = await post(a, BODY);
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ ok: false, error: { code: 'read_only', message: 'Skills directory is read-only' } });
    expect(publish).not.toHaveBeenCalled();
  });

  it.each([
    ['name of 257 chars', { ...BODY, name: 'a'.repeat(257) }],
    ['path of 513 chars', { ...BODY, files: [{ path: 'a'.repeat(513), b64: 'AA==' }] }],
    ['empty path', { ...BODY, files: [{ path: '', b64: 'AA==' }] }],
  ])('rejects %s with 400', async (_label, payload) => {
    const { upload, value } = port();
    const a = await build({ skillsUpload: value });
    const res = await post(a, payload);
    expect(res.statusCode).toBe(400);
    expect(upload).not.toHaveBeenCalled();
  });

  it('accepts a name of 256 chars and a path of 512 chars (boundaries)', async () => {
    const { upload, value } = port();
    const a = await build({ skillsUpload: value });
    const res = await post(a, { name: 'a'.repeat(256), files: [{ path: 'p'.repeat(512), b64: 'AA==' }] });
    expect(res.statusCode).toBe(200);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('bundleDigest is order-independent and equals the sha256 of the sorted path/b64 records', async () => {
    const { createHash } = await import('node:crypto');
    const files = [{ path: 'b.md', b64: 'QkI=' }, { path: 'SKILL.md', b64: 'IyBoaQ==' }];
    const expected = createHash('sha256')
      .update('SKILL.md\0IyBoaQ==\n')
      .update('b.md\0QkI=\n')
      .digest('hex');
    expect(bundleDigest(files)).toBe(`sha256:${expected}`);
    expect(bundleDigest([...files].reverse())).toBe(`sha256:${expected}`);
  });

  it('serves a page that omits the upload form when disabled and shows it when enabled', async () => {
    const off = await build({ skillsCatalog: async () => ({ enabled: true, pod: 'p', lastRefreshedAt: null, served: [], rejections: [] }) });
    const offRes = await off.inject({ method: 'GET', url: '/admin/skills', headers: { cookie } });
    expect(offRes.body).not.toContain('webkitdirectory');
    await off.close();
    const { value } = port();
    const on = await build({ skillsUpload: value, skillsCatalog: async () => ({ enabled: true, pod: 'p', lastRefreshedAt: null, served: [], rejections: [] }) });
    const onRes = await on.inject({ method: 'GET', url: '/admin/skills', headers: { cookie } });
    expect(onRes.body).toContain('webkitdirectory');
  });
});
