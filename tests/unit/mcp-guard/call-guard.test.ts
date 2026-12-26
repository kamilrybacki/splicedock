import { describe, expect, it, vi } from 'vitest';
import { createCallGuard } from '../../../src/services/mcp-guard/call-guard.js';
import { createPatternSecretMatcher } from '../../../src/services/mcp-guard/secret-patterns.js';
import type { McpGuardRepository, SensitivityKey } from '../../../src/contracts/outbound/mcp-guard.js';

const caller = { profile: 'p', agent: 'a', authenticated: true, tokenId: 't1' };
const KEY = 'mcp_proxy:up';

function fakeRepo(over: Partial<{ admitted: boolean; digest: string | null; sensitive: boolean | 'throw'; evidence: string | null }> = {}) {
  const marks: SensitivityKey[] = [];
  const o = { admitted: true, digest: 'd1', sensitive: false as boolean | 'throw', evidence: null as string | null, ...over };
  const repo = {
    getGeneration: async () => (o.digest === null ? null : { subjectDigest: o.digest, generation: 1, admittedGeneration: o.admitted ? 1 : null, admittedEvidence: o.evidence }),
    isSensitive: async () => { if (o.sensitive === 'throw') throw new Error('db down'); return o.sensitive; },
    markSensitive: async (k: SensitivityKey) => { marks.push(k); },
  } as unknown as McpGuardRepository;
  return { repo, marks };
}
const mk = (repo: McpGuardRepository, enabled = true) =>
  createCallGuard({ repo, enabled, now: () => 1000, ttlMs: 500, secrets: createPatternSecretMatcher() });

describe('call guard', () => {
  it('allows everything when disabled, touching no state', async () => {
    const { repo } = fakeRepo({ admitted: false });
    expect(await mk(repo, false).checkCall({ caller: { ...caller, authenticated: false, tokenId: null }, subjectKey: KEY, args: {} })).toEqual({ allowed: true });
  });
  it('denies anonymous callers', async () => {
    const g = mk(fakeRepo().repo);
    expect(await g.checkCall({ caller: { ...caller, authenticated: false }, subjectKey: KEY, args: {} })).toMatchObject({ allowed: false, reason: 'anonymous-caller' });
    expect(await g.checkCall({ caller: { ...caller, tokenId: null }, subjectKey: KEY, args: {} })).toMatchObject({ allowed: false, reason: 'anonymous-caller' });
  });
  it('denies a revoked or unknown subject', async () => {
    expect(await mk(fakeRepo({ admitted: false }).repo).checkCall({ caller, subjectKey: KEY, args: {} })).toMatchObject({ allowed: false, reason: 'not-admitted' });
    expect(await mk(fakeRepo({ digest: null }).repo).checkCall({ caller, subjectKey: KEY, args: {} })).toMatchObject({ allowed: false, reason: 'not-admitted' });
  });
  it('denies after a sensitive read and when the flag cannot be read', async () => {
    expect(await mk(fakeRepo({ sensitive: true }).repo).checkCall({ caller, subjectKey: KEY, args: {} })).toMatchObject({ allowed: false, reason: 'sensitive-session' });
    expect(await mk(fakeRepo({ sensitive: 'throw' }).repo).checkCall({ caller, subjectKey: KEY, args: {} })).toMatchObject({ allowed: false, reason: 'sensitivity-unavailable' });
  });
  it('blocks outbound secrets reporting rule ids only', async () => {
    const secret = 'sk-' + 'a'.repeat(30);
    const r = await mk(fakeRepo().repo).checkCall({ caller, subjectKey: KEY, args: { nested: [{ v: secret }] } });
    expect(r).toMatchObject({ allowed: false, reason: 'outbound-secret' });
    expect(JSON.stringify(r)).not.toContain(secret);
  });
  it('allows a clean admitted call', async () => {
    expect(await mk(fakeRepo().repo).checkCall({ caller, subjectKey: KEY, args: { q: 'hello' } })).toMatchObject({ allowed: true });
  });
  it('marks sensitivity with a TTL keyed by profile, agent and token', async () => {
    const { repo, marks } = fakeRepo();
    const res = await mk(repo).recordSensitiveRead(caller);
    expect(res).toBe(true);
    expect(marks).toEqual([{ profile: 'p', agent: 'a', tokenId: 't1' }]);
  });
  it('cannot mark an anonymous caller (so it is denied instead)', async () => {
    expect(await mk(fakeRepo().repo).recordSensitiveRead({ ...caller, tokenId: null })).toBe(false);
  });
  it('reports admission for the tools/list filter, true when disabled', async () => {
    expect(await mk(fakeRepo().repo).isAdmitted(KEY)).toBe(true);
    expect(await mk(fakeRepo({ admitted: false }).repo).isAdmitted(KEY)).toBe(false);
    expect(await mk(fakeRepo({ digest: null }).repo).isAdmitted(KEY)).toBe(false);
    expect(await mk(fakeRepo({ admitted: false }).repo, false).isAdmitted(KEY)).toBe(true);
  });
  it('inspects upstream results only when enabled and emits a bounded event', async () => {
    const events: string[] = [];
    const g = createCallGuard({ repo: fakeRepo().repo, enabled: true, now: () => 1, ttlMs: 1, secrets: createPatternSecretMatcher(), maxResultBytes: 50, onEvent: e => events.push(e) });
    expect(await g.checkResult({ content: [{ type: 'text', text: 'ok' }] })).toMatchObject({ ok: true, masked: 0 });
    expect(await g.checkResult({ content: [{ type: 'text', text: 'x'.repeat(200) }] })).toEqual({ ok: false, reason: 'result-too-large' });
    expect(await g.checkResult({ content: [{ type: 'bogus' }] })).toEqual({ ok: false, reason: 'unsupported-content' });
    expect(events).toEqual(['deny_result_too_large', 'deny_unsupported_content']);
    expect(await mk(fakeRepo().repo, false).checkResult({ content: [{ type: 'bogus' }] })).toMatchObject({ ok: true, masked: 0 });
  });
  it('blocks results that carry a secret, including inside structuredContent', async () => {
    const events: string[] = [];
    const g = createCallGuard({ repo: fakeRepo().repo, enabled: true, now: () => 1, ttlMs: 1, secrets: createPatternSecretMatcher(), onEvent: e => events.push(e) });
    const key = 'sk-ant-api03-secretsecretsecretsecret';
    expect(await g.checkResult({ content: [{ type: 'text', text: `token ${key}` }] })).toEqual({ ok: false, reason: 'result-secret' });
    expect(await g.checkResult({ content: [], structuredContent: { nested: { k: key } } })).toEqual({ ok: false, reason: 'result-secret' });
    expect(await g.checkResult({ content: [{ type: 'text', text: 'fine' }] })).toMatchObject({ ok: true, masked: 0 });
    expect(events).toEqual(['deny_result_secret', 'deny_result_secret']);
  });
  it('binds the allowed call to its admitted generation and rejects release after it moved on', async () => {
    const g = mk(fakeRepo().repo);
    const v = await g.checkCall({ caller, subjectKey: KEY, args: {} });
    expect(v).toEqual({ allowed: true, generation: 1 });
    expect(await g.isAdmitted(KEY, 1)).toBe(true);
    expect(await g.isAdmitted(KEY, 0)).toBe(false);
  });
  it('decides from ONE read of the row: a revoke + re-admit between two reads cannot pass the release check', async () => {
    const base = fakeRepo().repo;
    // The row as this guard read it: generation 1, not admitted. A separate digest-only read would
    // already see the re-admission (generation 2) and wrongly say yes.
    const racing = { ...base, isAdmitted: async () => true } as unknown as McpGuardRepository;
    const g = mk({
      ...racing,
      getGeneration: async () => ({ subjectDigest: 'd1', generation: 1, admittedGeneration: null, admittedEvidence: null }),
    } as unknown as McpGuardRepository);
    expect(await g.isAdmitted(KEY, 1)).toBe(false);
    expect(await g.isAdmitted(KEY)).toBe(false);
  });
  it('makes no external request on the call path, even from a freshly built guard (empty RAM)', async () => {
    const fetchSpy = vi.fn(async () => { throw new Error('network used on call path'); });
    vi.stubGlobal('fetch', fetchSpy);
    try {
      // A new guard instance models a restart: only the durable repository is available.
      const r = await mk(fakeRepo().repo).checkCall({ caller, subjectKey: KEY, args: { q: 'hello' } });
      expect(r).toMatchObject({ allowed: true });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
  it('denies when the arguments exceed the inspection limits (incomplete coverage)', async () => {
    const g = mk(fakeRepo().repo);
    const deep = { a: { a: { a: { a: { a: { a: { a: { a: { a: { a: 'sk-ant-api03-secretsecretsecretsecret' } } } } } } } } } };
    const wide = Array.from({ length: 2500 }, (_, i) => `v${i}`);
    expect(await g.checkCall({ caller, subjectKey: KEY, args: deep })).toMatchObject({ allowed: false, reason: 'outbound-uninspectable' });
    expect(await g.checkCall({ caller, subjectKey: KEY, args: wide })).toMatchObject({ allowed: false, reason: 'outbound-uninspectable' });
  });
});

describe('call guard evidence freshness (dispatch and release)', () => {
  const withFresh = (evidenceFresh: () => Promise<boolean>) =>
    createCallGuard({ repo: fakeRepo().repo, enabled: true, now: () => 1000, ttlMs: 500, secrets: createPatternSecretMatcher(), evidenceFresh });
  it('denies a call when the evidence snapshot has gone stale', async () => {
    expect(await withFresh(async () => false).checkCall({ caller, subjectKey: KEY, args: {} })).toMatchObject({ allowed: false, reason: 'evidence-stale' });
  });
  it('fails closed when the freshness check throws', async () => {
    const g = withFresh(async () => { throw new Error('down'); });
    expect(await g.checkCall({ caller, subjectKey: KEY, args: {} })).toMatchObject({ allowed: false, reason: 'guard-unavailable' });
  });
  it('allows a call while the evidence is fresh', async () => {
    expect(await withFresh(async () => true).checkCall({ caller, subjectKey: KEY, args: {} })).toMatchObject({ allowed: true });
  });
  it('re-checks at result release (generation given) but not for the tools/list filter', async () => {
    const stale = withFresh(async () => false);
    expect(await stale.isAdmitted(KEY, 1)).toBe(false);
    expect(await stale.isAdmitted(KEY)).toBe(true);
    expect(await withFresh(async () => { throw new Error('x'); }).isAdmitted(KEY, 1)).toBe(false);
  });
});

describe('call guard evidence-stale cause and sources', () => {
  const base = { enabled: true, now: () => 1000, ttlMs: 500, secrets: createPatternSecretMatcher() };
  it('names the changed sources for a revision mismatch', async () => {
    const g = createCallGuard({ ...base, repo: fakeRepo({ evidence: 'a@1,b@2' }).repo, currentEvidence: async () => 'a@1,b@3' });
    expect(await g.checkCall({ caller, subjectKey: KEY, args: {} })).toEqual({ allowed: false, reason: 'evidence-stale', cause: 'revision', staleSources: ['b'] });
  });
  it('names the stale snapshot sources reported by the hook', async () => {
    const g = createCallGuard({ ...base, repo: fakeRepo().repo, evidenceFresh: async () => false, staleSources: async () => ['urlhaus'] });
    expect(await g.checkCall({ caller, subjectKey: KEY, args: {} })).toEqual({ allowed: false, reason: 'evidence-stale', cause: 'snapshot', staleSources: ['urlhaus'] });
  });
  it('keeps the cause but omits the sources when the hook is absent or throws', async () => {
    const noHook = createCallGuard({ ...base, repo: fakeRepo().repo, evidenceFresh: async () => false });
    expect(await noHook.checkCall({ caller, subjectKey: KEY, args: {} })).toEqual({ allowed: false, reason: 'evidence-stale', cause: 'snapshot' });
    const throwing = createCallGuard({ ...base, repo: fakeRepo().repo, evidenceFresh: async () => false, staleSources: async () => { throw new Error('x'); } });
    expect(await throwing.checkCall({ caller, subjectKey: KEY, args: {} })).toEqual({ allowed: false, reason: 'evidence-stale', cause: 'snapshot' });
  });
});

describe('call guard revision binding', () => {
  const mkB = (admittedEvidence: string | null, currentEvidence: () => Promise<string | null>, onEvidenceStale = vi.fn()) => ({
    onEvidenceStale,
    guard: createCallGuard({ repo: fakeRepo({ evidence: admittedEvidence }).repo, enabled: true, now: () => 1000, ttlMs: 500, secrets: createPatternSecretMatcher(), currentEvidence, onEvidenceStale }),
  });
  it('allows while the admitted revision equals the current one', async () => {
    const { guard, onEvidenceStale } = mkB('s:1', async () => 's:1');
    expect(await guard.checkCall({ caller, subjectKey: KEY, args: {} })).toMatchObject({ allowed: true });
    expect(onEvidenceStale).not.toHaveBeenCalled();
  });
  it('denies on a newer revision and nudges a re-probe', async () => {
    const { guard, onEvidenceStale } = mkB('s:1', async () => 's:2');
    expect(await guard.checkCall({ caller, subjectKey: KEY, args: {} })).toMatchObject({ allowed: false, reason: 'evidence-stale' });
    expect(onEvidenceStale).toHaveBeenCalledTimes(1);
  });
  it('denies an admission that recorded no revision', async () => {
    const { guard } = mkB(null, async () => 's:1');
    expect(await guard.checkCall({ caller, subjectKey: KEY, args: {} })).toMatchObject({ allowed: false, reason: 'evidence-stale' });
  });
  it('fails closed when the current revision is unreadable', async () => {
    expect(await mkB('s:1', async () => null).guard.checkCall({ caller, subjectKey: KEY, args: {} })).toMatchObject({ allowed: false, reason: 'evidence-stale' });
    expect(await mkB('s:1', async () => { throw new Error('x'); }).guard.checkCall({ caller, subjectKey: KEY, args: {} })).toMatchObject({ allowed: false, reason: 'guard-unavailable' });
  });
  it('applies at release but not the tools/list filter', async () => {
    const { guard } = mkB('s:1', async () => 's:2');
    expect(await guard.isAdmitted(KEY, 1)).toBe(false);
    expect(await guard.isAdmitted(KEY)).toBe(true);
  });
  it('release re-reads the generation after the freshness awaits so a revoke during them blocks it', async () => {
    let revoked = false;
    const repo = {
      getGeneration: async () => ({ subjectDigest: 'd1', generation: 1, admittedGeneration: revoked ? null : 1, admittedEvidence: null }),
    } as unknown as McpGuardRepository;
    const g = createCallGuard({
      repo, enabled: true, now: () => 1000, ttlMs: 500, secrets: createPatternSecretMatcher(),
      evidenceFresh: async () => { revoked = true; return true; },
    });
    expect(await g.isAdmitted(KEY, 1)).toBe(false);
  });
});
