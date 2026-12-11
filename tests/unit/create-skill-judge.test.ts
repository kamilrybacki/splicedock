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
