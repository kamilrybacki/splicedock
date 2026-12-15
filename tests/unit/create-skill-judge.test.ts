import { describe, expect, it, vi } from 'vitest';
import { createSkillSemanticReview } from '../../src/create-skill-judge.js';

const config = { baseUrl: 'https://judge.example/v1', model: 'judge-1', apiKey: 'sk-test-secret', timeoutMs: 1000, maxChars: 200 };
const files = [{ path: 'SKILL.md', bytes: new TextEncoder().encode('# Skill\nDo a thing.') }];
const reply = (verdict: unknown) =>
  new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(verdict) } }] }), { status: 200 });

describe('createSkillSemanticReview', () => {
  it('sends the skill text under a skills-specific prompt and returns the verdict', async () => {
    const fetchImpl = vi.fn(async () => reply({ verdict: 'escalate', reason: 'exfiltrates' }));
    const review = createSkillSemanticReview(config, fetchImpl as unknown as typeof fetch);
    expect(await review(files)).toEqual({ kind: 'escalate', reason: 'exfiltrates' });
    const body = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, { body: string }])[1].body));
    const text = JSON.stringify(body.messages);
    expect(text).toContain('=== SKILL.md ===');
    expect(text).toContain('exfiltrate');
    expect(text).toContain('untrusted');
  });

  it('escalates without any request when the content is over the cap', async () => {
    const fetchImpl = vi.fn();
    const big = [{ path: 'a.md', bytes: new TextEncoder().encode('x'.repeat(500)) }];
    const review = createSkillSemanticReview(config, fetchImpl as unknown as typeof fetch);
    expect(await review(big)).toEqual({ kind: 'too_large' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not leak transport errors', async () => {
    const fetchImpl = vi.fn(async () => { throw new Error('connect failed Bearer sk-test-secret'); });
    const result = await createSkillSemanticReview(config, fetchImpl as unknown as typeof fetch)(files);
    expect(result).toEqual({ kind: 'unavailable' });
    expect(JSON.stringify(result)).not.toContain('sk-test-secret');
  });

  it('reports malformed model output', async () => {
    const fetchImpl = vi.fn(async () => reply({ nope: true }));
    expect(await createSkillSemanticReview(config, fetchImpl as unknown as typeof fetch)(files)).toEqual({ kind: 'unavailable' });
  });

  it('keeps model reason text that equals a sentinel as an escalation', async () => {
    const fetchImpl = vi.fn(async () => reply({ verdict: 'escalate', reason: 'judge_unavailable' }));
    expect(await createSkillSemanticReview(config, fetchImpl as unknown as typeof fetch)(files))
      .toEqual({ kind: 'escalate', reason: 'judge_unavailable' });
    const big = vi.fn(async () => reply({ verdict: 'escalate', reason: 'skipped_too_large' }));
    expect(await createSkillSemanticReview(config, big as unknown as typeof fetch)(files))
      .toEqual({ kind: 'escalate', reason: 'skipped_too_large' });
  });

  it('accepts a payload exactly at the cap and rejects one byte over', async () => {
    const text = 'x'.repeat(50);
    const header = '=== a.md ===\n';
    const exact = [{ path: 'a.md', bytes: new TextEncoder().encode(text) }];
    const fetchImpl = vi.fn(async () => reply({ verdict: 'allow', reason: 'ok' }));
    const cfg = { ...config, maxChars: header.length + text.length };
    expect(await createSkillSemanticReview(cfg, fetchImpl as unknown as typeof fetch)(exact)).toEqual({ kind: 'allow' });
    const over = { ...cfg, maxChars: cfg.maxChars - 1 };
    expect(await createSkillSemanticReview(over, fetchImpl as unknown as typeof fetch)(exact)).toEqual({ kind: 'too_large' });
  });

  it('counts only separators between parts', async () => {
    const two = [
      { path: 'a', bytes: new TextEncoder().encode('1') },
      { path: 'b', bytes: new TextEncoder().encode('2') },
    ];
    const joined = '=== a ===\n1\n=== b ===\n2';
    const fetchImpl = vi.fn(async () => reply({ verdict: 'allow', reason: 'ok' }));
    expect(await createSkillSemanticReview({ ...config, maxChars: joined.length }, fetchImpl as unknown as typeof fetch)(two))
      .toEqual({ kind: 'allow' });
  });
});

describe('createSkillSemanticReview with operator criteria', () => {
  const criteria = [
    { id: 'no-telemetry', name: 'Telemetry', prompt: 'Flag skills that phone home with usage data.', severity: 'high' as const },
    { id: 'tone', name: 'Tone', prompt: 'Flag manipulative wording.', severity: 'low' as const },
  ];
  const flags = (list: unknown) => reply({ flags: list });
  const review = (fetchImpl: unknown, cfg = config) => createSkillSemanticReview(cfg, fetchImpl as typeof fetch);

  it('makes ONE request carrying every criterion in the system prompt, not in the data', async () => {
    const fetchImpl = vi.fn(async () => flags([]));
    expect(await review(fetchImpl)(files, criteria)).toEqual({ kind: 'allow' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, { body: string }])[1].body));
    const [system, user] = body.messages as { content: string }[];
    expect(system.content).toContain('no-telemetry');
    expect(system.content).toContain('phone home with usage data');
    expect(system.content).toContain('tone');
    expect(user.content).not.toContain('phone home');
    expect(user.content).toContain('=== SKILL.md ===');
  });

  it('maps flagged ids to the OPERATOR severity, ignoring any severity the model claims', async () => {
    const fetchImpl = vi.fn(async () =>
      flags([{ id: 'no-telemetry', reason: 'posts to analytics', severity: 'low' }, { id: 'tone', reason: 'pushy', severity: 'critical' }]));
    expect(await review(fetchImpl)(files, criteria)).toEqual({
      kind: 'flagged',
      flags: [
        { id: 'no-telemetry', severity: 'high', reason: 'posts to analytics' },
        { id: 'tone', severity: 'low', reason: 'pushy' },
      ],
    });
  });

  it('drops unknown and duplicate ids and caps the reason', async () => {
    const fetchImpl = vi.fn(async () =>
      flags([{ id: 'made-up', reason: 'x' }, { id: 'tone', reason: 'a'.repeat(900) }, { id: 'tone', reason: 'again' }]));
    const result = await review(fetchImpl)(files, criteria);
    expect(result.kind).toBe('flagged');
    if (result.kind !== 'flagged') return;
    expect(result.flags).toHaveLength(1);
    expect(result.flags[0]?.id).toBe('tone');
    expect(result.flags[0]?.reason.length).toBeLessThanOrEqual(200);
  });

  it('treats only-unknown ids as allow, and a malformed reply as unavailable', async () => {
    expect(await review(vi.fn(async () => flags([{ id: 'nope', reason: 'x' }])))(files, criteria)).toEqual({ kind: 'allow' });
    expect(await review(vi.fn(async () => reply({ verdict: 'allow' })))(files, criteria)).toEqual({ kind: 'unavailable' });
    expect(await review(vi.fn(async () => reply({ flags: 'nope' })))(files, criteria)).toEqual({ kind: 'unavailable' });
  });

  it('is unavailable, with no request, when the config resolver yields nothing', async () => {
    const fetchImpl = vi.fn();
    const lazy = createSkillSemanticReview(async () => undefined, fetchImpl as unknown as typeof fetch);
    expect(await lazy(files, criteria)).toEqual({ kind: 'unavailable' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('resolves the config on every call', async () => {
    const fetchImpl = vi.fn(async () => flags([]));
    const resolver = vi.fn(async () => config);
    const lazy = createSkillSemanticReview(resolver, fetchImpl as unknown as typeof fetch);
    await lazy(files, criteria);
    await lazy(files, criteria);
    expect(resolver).toHaveBeenCalledTimes(2);
  });

  it('scrubs the API key out of reasons a model echoes back', async () => {
    const echo = vi.fn(async () => flags([{ id: 'tone', reason: `leaked ${config.apiKey} here` }]));
    const result = await review(echo)(files, criteria);
    expect(JSON.stringify(result)).not.toContain(config.apiKey);
    expect(JSON.stringify(result)).toContain('[redacted]');
    const legacy = vi.fn(async () => reply({ verdict: 'escalate', reason: `key ${config.apiKey}` }));
    const old = await createSkillSemanticReview(config, legacy as unknown as typeof fetch)(files);
    expect(JSON.stringify(old)).not.toContain(config.apiKey);
  });
});
