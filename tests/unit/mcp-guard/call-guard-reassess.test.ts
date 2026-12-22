import { describe, expect, it, vi } from 'vitest';
import { createCallGuard, type CallGuardDeps } from '../../../src/services/mcp-guard/call-guard.js';
import { createPatternSecretMatcher } from '../../../src/services/mcp-guard/secret-patterns.js';
import { createBoundedReassess } from '../../../src/services/mcp-guard/reassess.js';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';

const caller = { profile: 'p', agent: 'a', authenticated: true, tokenId: 't1' };
const KEY = 'mcp_proxy:up';
const call = { caller, subjectKey: KEY, args: {} };

/** Admission state a re-assessment can change between two guard reads. */
function world(over: { sensitive?: boolean } = {}) {
  const state = { current: 's@2', evidence: 's@1', generation: 1, admitted: true };
  const repo = {
    getGeneration: async () => ({ subjectDigest: 'd1', generation: state.generation, admittedGeneration: state.admitted ? state.generation : null, admittedEvidence: state.evidence }),
    isSensitive: async () => over.sensitive ?? false,
  } as unknown as McpGuardRepository;
  const onEvidenceStale = vi.fn();
  const guard = (deps: Partial<CallGuardDeps>) => createCallGuard({
    repo, enabled: true, now: () => 1000, ttlMs: 500, secrets: createPatternSecretMatcher(),
    currentEvidence: async () => state.current, onEvidenceStale, ...deps,
  });
  const rebind = () => vi.fn(async (_key: string) => { state.evidence = state.current; });
  return { state, guard, rebind, onEvidenceStale };
}

describe('call guard re-assessment on a newer evidence revision', () => {
  it('allows the call once the subject is re-bound, without nudging a full re-probe', async () => {
    const w = world();
    const reassess = w.rebind();
    expect(await w.guard({ reassess }).checkCall(call)).toEqual({ allowed: true, generation: 1 });
    expect(reassess).toHaveBeenCalledWith(KEY);
    expect(w.onEvidenceStale).not.toHaveBeenCalled();
  });

  it('denies a call whose subject was re-admitted as another generation while it waited', async () => {
    const w = world();
    const reassess = async () => { w.state.generation = 2; w.state.evidence = w.state.current; };
    expect(await w.guard({ reassess }).checkCall(call)).toEqual({ allowed: false, reason: 'not-admitted' });
  });

  it.each([
    ['does nothing', async () => {}],
    ['rejects', async () => { throw new Error('upstream down'); }],
  ])('stays denied when the re-assessment %s', async (_name, reassess) => {
    const w = world();
    expect(await w.guard({ reassess }).checkCall(call)).toEqual({ allowed: false, reason: 'evidence-stale', cause: 'revision', staleSources: ['s'] });
    expect(w.onEvidenceStale).toHaveBeenCalledTimes(1);
  });

  it('stays denied when the evidence moves again during the re-assessment', async () => {
    const w = world();
    const reassess = async () => { w.state.evidence = w.state.current; w.state.current = 's@3'; };
    expect(await w.guard({ reassess }).checkCall(call)).toMatchObject({ allowed: false, reason: 'evidence-stale' });
  });

  it('denies a subject the re-assessment revoked', async () => {
    const w = world();
    const reassess = async () => { w.state.admitted = false; };
    expect(await w.guard({ reassess }).checkCall(call)).toEqual({ allowed: false, reason: 'not-admitted' });
  });

  it('still runs every later check after a successful re-bind', async () => {
    const s = world({ sensitive: true });
    expect(await s.guard({ reassess: s.rebind() }).checkCall(call)).toMatchObject({ allowed: false, reason: 'sensitive-session' });
    const o = world();
    expect(await o.guard({ reassess: o.rebind() }).checkCall({ ...call, args: { k: 'sk-' + 'a'.repeat(30) } })).toMatchObject({ allowed: false, reason: 'outbound-secret' });
  });

  it('does not re-assess when the current revision is unreadable', async () => {
    const w = world();
    const reassess = w.rebind();
    const r = await w.guard({ reassess, currentEvidence: async () => null }).checkCall(call);
    expect(r).toMatchObject({ allowed: false, reason: 'evidence-stale' });
    expect(reassess).not.toHaveBeenCalled();
  });

  it('releases a result when the subject is re-bound at the same generation', async () => {
    const w = world();
    expect(await w.guard({ reassess: w.rebind() }).isAdmitted(KEY, 1)).toBe(true);
  });

  it('withholds a result when the re-assessment produced another generation', async () => {
    const w = world();
    const reassess = async () => { w.state.generation = 2; w.state.evidence = w.state.current; };
    expect(await w.guard({ reassess }).isAdmitted(KEY, 1)).toBe(false);
  });

  it('withholds a result when the snapshot aged out during the re-assessment', async () => {
    const w = world();
    let fresh = true;
    const reassess = async () => { fresh = false; w.state.evidence = w.state.current; };
    expect(await w.guard({ reassess, evidenceFresh: async () => fresh }).isAdmitted(KEY, 1)).toBe(false);
  });

  it('denies a call whose admission is revoked while the revision is re-read', async () => {
    const w = world();
    let reads = 0;
    const currentEvidence = async () => { if (++reads === 2) w.state.admitted = false; return w.state.current; };
    expect(await w.guard({ reassess: w.rebind(), currentEvidence }).checkCall(call)).toEqual({ allowed: false, reason: 'not-admitted' });
  });

  it('withholds a result when a new revision is published during the freshness check', async () => {
    const w = world();
    const evidenceFresh = async () => { w.state.current = 's@3'; return true; };
    expect(await w.guard({ reassess: w.rebind(), evidenceFresh }).isAdmitted(KEY, 1)).toBe(false);
  });

  it('names why a result is withheld', async () => {
    const moved = world();
    expect(await moved.guard({ reassess: moved.rebind() }).releaseDenial(KEY, 99)).toBe('generation-changed');
    const revoked = world();
    revoked.state.admitted = false;
    expect(await revoked.guard({}).releaseDenial(KEY, 1)).toBe('not-admitted');
    const stale = world();
    expect(await stale.guard({}).releaseDenial(KEY, 1)).toBe('evidence-stale');
    const aged = world();
    expect(await aged.guard({ reassess: aged.rebind(), evidenceFresh: async () => false }).releaseDenial(KEY, 1)).toBe('evidence-stale');
    const broken = world();
    expect(await broken.guard({ currentEvidence: async () => { throw new Error('db'); } }).releaseDenial(KEY, 1)).toBe('guard-unavailable');
    const fine = world();
    expect(await fine.guard({ reassess: fine.rebind() }).releaseDenial(KEY, 1)).toBeNull();
  });

  it('never waits in the tools/list filter', async () => {
    const w = world();
    const reassess = w.rebind();
    expect(await w.guard({ reassess }).isAdmitted(KEY)).toBe(true);
    expect(reassess).not.toHaveBeenCalled();
  });
});

describe('bounded re-assessment', () => {
  const cfg = { name: 'up' };
  it('refreshes the upstream behind the subject key', async () => {
    const refresh = vi.fn(async () => {});
    await createBoundedReassess({ upstreams: () => [cfg], refresh, timeoutMs: 1000 })(KEY);
    expect(refresh).toHaveBeenCalledWith(cfg);
  });

  it('ignores a subject with no configured upstream', async () => {
    const refresh = vi.fn(async () => {});
    const reassess = createBoundedReassess({ upstreams: () => [cfg], refresh, timeoutMs: 1000 });
    await reassess('mcp_proxy:other');
    await reassess('something:up');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('gives up after the timeout', async () => {
    vi.useFakeTimers();
    try {
      let done = false;
      const p = createBoundedReassess({ upstreams: () => [cfg], refresh: () => new Promise<void>(() => {}), timeoutMs: 1000 })(KEY).then(() => { done = true; });
      await vi.advanceTimersByTimeAsync(999);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await p;
      expect(done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('re-assessment single flight', () => {
  const upstreams = () => [{ name: 'up' }, { name: 'other' }];

  it('shares one refresh among concurrent calls, without blocking another upstream', async () => {
    const releases = new Map<string, () => void>();
    const refresh = vi.fn((cfg: { name: string }) => new Promise<void>(resolve => { releases.set(cfg.name, resolve); }));
    const reassess = createBoundedReassess({ upstreams, refresh, timeoutMs: 1000 });
    const a = reassess(KEY);
    const b = reassess(KEY);
    const c = reassess('mcp_proxy:other');
    expect(refresh).toHaveBeenCalledTimes(2);
    releases.get('other')?.();
    await c;
    releases.get('up')?.();
    await Promise.all([a, b]);
    void reassess(KEY);
    expect(refresh).toHaveBeenCalledTimes(3);
    releases.get('up')?.();
  });

  it('swallows a failed refresh', async () => {
    const reassess = createBoundedReassess({ upstreams, refresh: async () => { throw new Error('down'); }, timeoutMs: 1000 });
    await expect(reassess(KEY)).resolves.toBeUndefined();
  });
});
