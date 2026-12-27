import { describe, expect, it, vi } from 'vitest';
import { createCallGuard, type GuardEvent, type Masking } from '../../../src/services/mcp-guard/call-guard.js';
import { createPatternSecretMatcher } from '../../../src/services/mcp-guard/secret-patterns.js';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';

const KEY = 'sk-' + 'a1'.repeat(12);
const caller = { profile: 'p', agent: 'a', authenticated: true, tokenId: 't1' };
const call = { caller, subjectKey: 'mcp_proxy:up' };
const text = (value: string) => ({ content: [{ type: 'text', text: value }] });

const repo = {
  getGeneration: async () => ({ subjectDigest: 'd', generation: 1, admittedGeneration: 1, admittedEvidence: null }),
  isSensitive: async () => false,
  markSensitive: vi.fn(async () => undefined),
} as unknown as McpGuardRepository;

const maskKnown = async (json: string): Promise<string> => json;

function guard(over: Partial<Masking> = {}, enabled = true) {
  const events: GuardEvent[] = [];
  const masking: Masking = {
    enabled: async () => true,
    masker: { mask: async json => json.replaceAll('hunter7', '[secret]'), maskKnown },
    onUnavailable: vi.fn(), onOutboundSecret: vi.fn(), ...over,
  };
  const g = createCallGuard({ repo, enabled, now: () => 1, ttlMs: 1, secrets: createPatternSecretMatcher(), masking, onEvent: e => events.push(e) });
  return { g, events, masking };
}
const broken = { mask: async () => { throw new Error('sito_timeout'); }, maskKnown };

describe('call guard with masking', () => {
  it('passes on a result with its secrets masked, and does not mark the session', async () => {
    const { g, events } = guard();
    expect(await g.checkResult(text(`hunter7 and ${KEY}`))).toEqual({ ok: true, result: text('[secret] and [secret]'), masked: 2 });
    expect(await g.checkResult(text('fine'))).toEqual({ ok: true, result: text('fine'), masked: 0 });
    expect(events).toEqual(['mask_result_secret']);
    expect(repo.markSensitive).not.toHaveBeenCalled();
  });

  it('still refuses what it cannot inspect', async () => {
    const { g } = guard();
    expect(await g.checkResult({ content: [{ type: 'bogus' }] })).toEqual({ ok: false, reason: 'unsupported-content' });
    expect(await g.checkResult(text('x'.repeat(1_100_000)))).toEqual({ ok: false, reason: 'result-too-large' });
  });

  it('blocks as before while the switch is off', async () => {
    const { g, events } = guard({ enabled: async () => false });
    expect(await g.checkResult(text(`key ${KEY}`))).toEqual({ ok: false, reason: 'result-secret' });
    expect(await g.checkResult(text('hunter7'))).toMatchObject({ ok: true, masked: 0 });
    expect(await g.sendsPlaceholder({ a: '[secret-1a2b]' })).toBe(false);
    expect(events).toEqual(['deny_result_secret']);
  });

  it('leaves the secrets of a server that hands them out, and still refuses what it cannot inspect', async () => {
    for (const over of [{}, { enabled: async () => false }, { masker: broken }]) {
      const { g, events } = guard(over);
      expect(await g.checkResult(text(`hunter7 and ${KEY}`), { allowSecrets: true })).toEqual({ ok: true, result: text(`hunter7 and ${KEY}`), masked: 0 });
      expect(await g.checkResult(text(KEY), { allowSecrets: false })).not.toMatchObject({ result: text(KEY) });
      expect(await g.checkResult({ content: [{ type: 'bogus' }] }, { allowSecrets: true })).toEqual({ ok: false, reason: 'unsupported-content' });
      expect(events.at(-1)).toBe('deny_unsupported_content');
    }
  });

  it('masks if the switch cannot be read', async () => {
    const { g } = guard({ enabled: async () => { throw new Error('db down'); } });
    expect(await g.checkResult(text('hunter7'))).toMatchObject({ masked: 1 });
  });

  it('blocks what the patterns know when the masker fails, and says why without content', async () => {
    const { g, events, masking } = guard({ masker: broken });
    expect(await g.checkResult(text(`key ${KEY}`))).toEqual({ ok: false, reason: 'result-secret' });
    expect(await g.checkResult(text('fine'))).toMatchObject({ ok: true, masked: 0 });
    expect(events).toEqual(['mask_unavailable', 'deny_result_secret', 'mask_unavailable']);
    expect(masking.onUnavailable).toHaveBeenCalledWith('sito_timeout');
  });

  it('blocks a result that is nested too deeply to be masked', async () => {
    let deep: unknown = 'x';
    for (let i = 0; i < 100_000; i++) deep = [deep];
    const { g } = guard();
    expect(await g.checkResult({ content: [], structuredContent: { deep } }).catch(() => 'threw')).not.toMatchObject({ ok: true });
  });

  it('blocks a result that would lose a field, although no pattern knows its secrets', async () => {
    const { g, events } = guard({ masker: { mask: async () => JSON.stringify({ content: [], structuredContent: { '[secret]': 2 } }), maskKnown } });
    expect(await g.checkResult({ content: [], structuredContent: { hunter7: 1, hunter8: 2 } })).toEqual({ ok: false, reason: 'result-secret' });
    expect(events).toEqual(['deny_result_secret']);
  });

  it('refuses a placeholder in the arguments of any call', async () => {
    const { g, events } = guard();
    expect(await g.sendsPlaceholder({ body: 'password: [secret-1a2b]' })).toBe(true);
    expect(await g.sendsPlaceholder({ body: 'password' })).toBe(false);
    expect(events).toEqual(['deny_outbound_placeholder']);
    expect(await guard({}, false).g.sendsPlaceholder({ a: '[secret]' })).toBe(false);
  });

  it('reports a secret in the arguments that no pattern knows, but lets the call go', async () => {
    const { g, events, masking } = guard();
    expect(await g.checkCall({ ...call, args: { password: 'hunter7' } })).toEqual({ allowed: true, generation: 1 });
    await vi.waitFor(() => expect(masking.onOutboundSecret).toHaveBeenCalledWith({ subjectKey: 'mcp_proxy:up', count: 1 }));
    expect(events).toEqual(['allow', 'observe_outbound_secret']);
  });

  it('does not wait for that, and survives its failure', async () => {
    let release = (): void => undefined;
    const slow = { mask: async (json: string) => { await new Promise<void>(resolve => { release = resolve; }); return json; }, maskKnown };
    expect(await guard({ masker: slow }).g.checkCall({ ...call, args: { a: 1 } })).toMatchObject({ allowed: true });
    release();
    const { g, masking } = guard({ masker: broken });
    expect(await g.checkCall({ ...call, args: { a: 1 } })).toMatchObject({ allowed: true });
    await vi.waitFor(() => expect(masking.onUnavailable).toHaveBeenCalled());
  });

  it('still blocks arguments that the patterns know', async () => {
    const { g, masking } = guard();
    expect(await g.checkCall({ ...call, args: { k: KEY } })).toMatchObject({ allowed: false, reason: 'outbound-secret', ruleIds: ['api-key-sk'] });
    expect(masking.onOutboundSecret).not.toHaveBeenCalled();
  });
});
