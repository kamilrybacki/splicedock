import { describe, expect, it, vi } from 'vitest';
import { createReviewApprovals, MCP_REVIEW_TOOL } from '../../../src/services/mcp-guard/review-approvals.js';
import type { ReviewService } from '../../../src/services/mcp-guard/review.js';

const input = { subjectKey: 'mcp_proxy:a', subjectDigest: 'd', findingsDigest: 'f', status: 'approved' as const, by: 'alice' };

function setup(check: 'ok' | 'stale' | 'not-found' | 'already-decided' = 'ok') {
  const decide = vi.fn().mockResolvedValue('decided');
  const review = { listPending: async () => [], decide, check: vi.fn().mockResolvedValue(check) } as unknown as ReviewService;
  const rows = new Map<string, { argv: readonly string[]; status: string }>();
  const approvals = {
    requestSystemApproval: vi.fn(async (r: { argv: readonly string[] }) => { rows.set('ap1', { argv: r.argv, status: 'approved' }); return { id: 'ap1', expires_at: 9 }; }),
    get: vi.fn(async (id: string) => rows.get(id) ?? null),
  };
  return { review, decide, approvals, svc: createReviewApprovals({ review, approvals }) };
}

describe('mcp review approvals (consent flow)', () => {
  it('requests a system approval instead of deciding directly', async () => {
    const { svc, approvals, decide } = setup();
    expect(await svc.requestDecision(input)).toEqual({ outcome: 'requested', approvalId: 'ap1' });
    expect(approvals.requestSystemApproval).toHaveBeenCalledOnce();
    expect(decide).not.toHaveBeenCalled();
  });
  it('refuses to open an approval for a stale or unknown review', async () => {
    for (const c of ['stale', 'not-found', 'already-decided'] as const) {
      const { svc, approvals } = setup(c);
      expect(await svc.requestDecision(input)).toEqual({ outcome: c });
      expect(approvals.requestSystemApproval).not.toHaveBeenCalled();
    }
  });
  it('applies the requested decision only when the approval is approved', async () => {
    const { svc, decide } = setup();
    await svc.requestDecision(input);
    expect(await svc.onDecision({ id: 'ap1', tool: MCP_REVIEW_TOOL, decision: 'rejected', by: 'bob' })).toBe(false);
    expect(decide).not.toHaveBeenCalled();
    expect(await svc.onDecision({ id: 'ap1', tool: MCP_REVIEW_TOOL, decision: 'approved', by: 'bob' })).toBe(true);
    expect(decide).toHaveBeenCalledWith({ subjectKey: 'mcp_proxy:a', subjectDigest: 'd', findingsDigest: 'f', status: 'approved', by: 'bob' });
  });
  it('ignores other tools and unknown approvals', async () => {
    const { svc, decide } = setup();
    expect(await svc.onDecision({ id: 'ap1', tool: 'skill_review', decision: 'approved', by: 'b' })).toBe(false);
    expect(await svc.onDecision({ id: 'nope', tool: MCP_REVIEW_TOOL, decision: 'approved', by: 'b' })).toBe(false);
    expect(decide).not.toHaveBeenCalled();
  });
});
