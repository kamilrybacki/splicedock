import { describe, expect, it, vi } from 'vitest';
import { gateIndicatorHooks } from '../../../src/dockwatch-gate.js';

const T0 = 1_000_000;
const row = (revision: number, publishedAt = T0) => ({ source: 's', revision, publishedAt }) as never;
const subject = { subject: { hosts: ['evil.example'], packages: [] } } as never;

function mk(over: { sources?: () => Promise<readonly string[]>; snap?: (s: string) => unknown } = {}) {
  const currentSnapshot = vi.fn(async (s: string) => (over.snap ? over.snap(s) : row(1)) as never);
  const findIndicators = vi.fn(async () => [] as never);
  const gate = gateIndicatorHooks({
    repo: { currentSnapshot, findIndicators } as never,
    sources: over.sources ?? (async () => ['a', 'b']),
    maxAgeMs: 10_000, enabled: async () => true, now: () => T0 + 1,
  });
  return { gate, currentSnapshot, findIndicators };
}

describe('gate.capture(): one source set and one snapshot read for token and facts', () => {
  it('resolves the required sources once, so a source dropping out between reads cannot desync them', async () => {
    let calls = 0;
    // First resolution: urlhaus-like source 'b' is required; any later resolution: it is not (key cleared).
    const sources = async () => (calls++ === 0 ? ['a', 'b'] : ['a']);
    const { gate } = mk({ sources, snap: (s) => (s === 'b' ? row(1, T0 - 50_000) : row(1)) });
    const cap = await gate.capture();
    const facts = await cap.extraFacts(subject);
    expect(calls).toBe(1);
    expect(cap.evidence).toBe('a@1,b@1');
    // 'b' is stale, and the facts must say so: they were computed over the same set the token names.
    expect(facts['indicatorSnapshot']).toEqual({ current: false });
  });

  it('reads each snapshot once: a revision published meanwhile cannot split the token from the facts', async () => {
    let rev = 1;
    const { gate, findIndicators } = mk({ sources: async () => ['a'], snap: () => row(rev++) });
    const cap = await gate.capture();
    await cap.extraFacts(subject);
    expect(cap.evidence).toBe('a@1');
    expect(findIndicators).toHaveBeenCalledWith('a', 1, 'host', ['evil.example']);
    expect(findIndicators).not.toHaveBeenCalledWith('a', 2, expect.anything(), expect.anything());
  });

  it('fails closed (no token, incomplete facts) when the snapshot read throws', async () => {
    const { gate } = mk({ sources: async () => ['a'], snap: () => { throw new Error('db'); } });
    const cap = await gate.capture();
    expect(cap.evidence).toBeNull();
    expect((await cap.extraFacts(subject))['indicatorSnapshot']).toEqual({ current: false });
  });

  it('keeps the off/audit tokens', async () => {
    const off = gateIndicatorHooks({ repo: { currentSnapshot: async () => null, findIndicators: async () => [] } as never, sources: ['a'], maxAgeMs: 1, enabled: async () => false });
    expect((await off.capture()).evidence).toBe('dockwatch:disabled');
    const audit = gateIndicatorHooks({ repo: { currentSnapshot: async () => null, findIndicators: async () => [] } as never, sources: ['a'], maxAgeMs: 1, enabled: async () => true, blocking: async () => false });
    expect((await audit.capture()).evidence).toBe('dockwatch:audit');
  });
});
