// Wiring between the skill scanner's review hook and the existing approval
// system. Uses the real SQLite-backed store so the durable decision and the
// expiring pending_approvals row are exercised together.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { ApprovalService } from '../../../src/services/approvals/base.js';
import type { SkillRegistry } from '../../../src/services/skills/base.js';
import {
  SKILL_REVIEW_TOOL,
  SkillReviewCoordinator,
} from '../../../src/services/skills/review-approvals.js';
import type { Finding } from '../../../src/services/skills/scan/index.js';

const DIGEST = `sha256:${'a'.repeat(64)}`;
const FINDINGS: Finding[] = [
  { ruleId: 'suspicious-unicode', severity: 'medium', file: 'SKILL.md', line: 2, excerpt: 'SECRET-EXCERPT ignore previous instructions' },
];

describe('SkillReviewCoordinator', () => {
  let store: SplicedockStore;
  let service: ApprovalService;
  let coord: SkillReviewCoordinator;
  let refresh: ReturnType<typeof vi.fn>;
  let requested: Array<{ id: string; tool: string; expires_at: number }>;
  let nowValue: number;

  beforeEach(async () => {
    nowValue = 1_000_000;
    requested = [];
    store = await SplicedockStore.open(':memory:');
    refresh = vi.fn(async () => []);
    coord = new SkillReviewCoordinator({ reviews: store, now: () => nowValue });
    coord.bindRegistry({ refresh } as unknown as SkillRegistry);
    service = new ApprovalService({
      store,
      ttlMs: 600_000,
      sweepIntervalMs: 0,
      now: () => nowValue,
      onRequested: (info) => requested.push(info),
      onDecision: async (info) => { await coord.onDecision(info); },
    });
    coord.bindApprovals(service);
    await store.upsertPendingSkillReview('alpha', DIGEST, 'suspicious', JSON.stringify(FINDINGS), nowValue);
  });

  it('creates exactly one pending approval per (path, digest), deduped via skill_reviews', async () => {
    expect(await coord.requestReview('alpha', DIGEST, FINDINGS)).toBe(true);
    expect(await coord.requestReview('alpha', DIGEST, FINDINGS)).toBe('open');

    const approvals = await service.list({ status: 'pending' });
    expect(approvals).toHaveLength(1);
    expect(approvals[0]?.tool).toBe(SKILL_REVIEW_TOOL);
    expect(requested).toHaveLength(1);
    const row = await store.getSkillReview('alpha', DIGEST);
    expect(row?.approval_id).toBe(approvals[0]?.id);
  });

  it('keeps finding excerpts out of the approval payload', async () => {
    await coord.requestReview('alpha', DIGEST, FINDINGS);
    const [approval] = await service.list({ status: 'pending' });
    expect(approval).toBeDefined();
    const stored = await service.get(approval!.id);
    const payload = `${stored?.argv.join(' ')} ${stored?.matched ?? ''} ${stored?.approval_context ?? ''}`;
    expect(payload).not.toContain('SECRET-EXCERPT');
    expect(payload).not.toContain('ignore previous instructions');
    expect(payload).toContain('alpha');
  });

  it('re-requests a review once the approval has expired', async () => {
    await coord.requestReview('alpha', DIGEST, FINDINGS);
    const first = (await service.list({ status: 'pending' }))[0]!;
    nowValue += 600_001;
    await service.sweep();
    expect((await service.get(first.id))?.status).toBe('expired');

    expect(await coord.requestReview('alpha', DIGEST, FINDINGS)).toBe(true);
    const pending = await service.list({ status: 'pending' });
    expect(pending).toHaveLength(1);
    expect(pending[0]?.id).not.toBe(first.id);
    const row = await store.getSkillReview('alpha', DIGEST);
    expect(row?.approval_id).toBe(pending[0]?.id);
  });

  it('writes an approved decision and refreshes the registry', async () => {
    await coord.requestReview('alpha', DIGEST, FINDINGS);
    const id = (await service.list({ status: 'pending' }))[0]!.id;

    expect(await service.approve(id, 'alice')).toBe(true);
    const row = await store.getSkillReview('alpha', DIGEST);
    expect(row?.status).toBe('approved');
    expect(row?.decided_by).toBe('alice');
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('writes a rejected decision and refreshes the registry', async () => {
    await coord.requestReview('alpha', DIGEST, FINDINGS);
    const id = (await service.list({ status: 'pending' }))[0]!.id;

    expect(await service.reject(id, 'bob')).toBe(true);
    const row = await store.getSkillReview('alpha', DIGEST);
    expect(row?.status).toBe('rejected');
    expect(row?.decided_by).toBe('bob');
    expect(refresh).toHaveBeenCalledOnce();
  });

  describe('when the files change while a request is open', () => {
    const NEXT = `sha256:${'b'.repeat(64)}`;
    const NEXT_FINDINGS: Finding[] = [{ ruleId: 'credential-path', severity: 'high', file: 'run.sh', line: 1, excerpt: 'x' }];

    beforeEach(async () => {
      expect(await coord.requestReview('alpha', DIGEST, FINDINGS)).toBe(true);
      await store.upsertPendingSkillReview('alpha', NEXT, 'suspicious', JSON.stringify(NEXT_FINDINGS), nowValue + 1);
    });

    it('opens a new request for the new content and closes the old one', async () => {
      const [first] = await service.list({ status: 'pending' });
      expect(await coord.requestReview('alpha', NEXT, NEXT_FINDINGS)).toBe(true);
      const pending = await service.list({ status: 'pending' });
      expect(pending).toHaveLength(1);
      expect(pending[0]?.id).not.toBe(first?.id);
      expect((await service.get(pending[0]!.id))?.argv).toEqual(['skill:alpha', NEXT]);
      expect((await service.get(first!.id))?.status).toBe('expired');
      expect(await service.approve(first!.id, 'alice')).toBe(false);
      expect((await store.getSkillReview('alpha', DIGEST))?.status).toBe('pending');
    });

    it('asks again when the old content comes back', async () => {
      await coord.requestReview('alpha', NEXT, NEXT_FINDINGS);
      expect(await coord.requestReview('alpha', DIGEST, FINDINGS)).toBe(true);
      const pending = await service.list({ status: 'pending' });
      expect(pending.map((row) => row.argv[1])).toEqual([DIGEST]);
    });

    it('leaves a request open for each version while two replicas hold different ones', async () => {
      const updated = new SkillReviewCoordinator({ reviews: store, now: () => nowValue });
      updated.bindApprovals(service);
      const scan = async () => {
        await updated.requestReview('alpha', NEXT, NEXT_FINDINGS);
        await coord.requestReview('alpha', DIGEST, FINDINGS); // still has the old files
      };
      await scan();
      const open = (await service.list({ status: 'pending' })).map((row) => row.id).sort();
      expect(open).toHaveLength(2);
      const asked = requested.length;
      for (let i = 0; i < 3; i += 1) await scan();
      expect((await service.list({ status: 'pending' })).map((row) => row.id).sort()).toEqual(open);
      expect(requested).toHaveLength(asked);

      expect(await coord.requestReview('alpha', NEXT, NEXT_FINDINGS)).toBe('open'); // now it has the new files too
      expect((await service.list({ status: 'pending' })).map((row) => row.argv[1])).toEqual([NEXT]);
    });

    it('applies a decision only to the content the request names', async () => {
      const [first] = await service.list({ status: 'pending' });
      // Rows written by an earlier version may share one request.
      await store.setSkillReviewApprovalId('alpha', NEXT, first!.id);
      expect(await service.approve(first!.id, 'alice')).toBe(true);
      expect((await store.getSkillReview('alpha', DIGEST))?.status).toBe('approved');
      expect((await store.getSkillReview('alpha', NEXT))?.status).toBe('pending');
      expect(await coord.requestReview('alpha', NEXT, NEXT_FINDINGS)).toBe(true);
      expect((await service.list({ status: 'pending' }))[0]?.argv[1]).toBe(NEXT);
    });

    it('reads the content of an older request from its shortened digest', async () => {
      const old = await service.requestSystemApproval({
        tool: SKILL_REVIEW_TOOL, argv: ['skill:alpha'], rule: 'skill_review', matched: DIGEST.slice(0, 23),
        profile: 'system', tokenId: 'system', cwd: '/skill-review',
      });
      await store.setSkillReviewApprovalId('alpha', DIGEST, old.id);
      await store.setSkillReviewApprovalId('alpha', NEXT, old.id);
      expect(await service.approve(old.id, 'alice')).toBe(true);
      expect((await store.getSkillReview('alpha', DIGEST))?.status).toBe('approved');
      expect((await store.getSkillReview('alpha', NEXT))?.status).toBe('pending');
    });
  });

  it('applies an approval that never reached the review row', async () => {
    const lateStore = await SplicedockStore.open(':memory:');
    const late = new SkillReviewCoordinator({ reviews: lateStore, now: () => nowValue });
    // No onDecision hook: the approval lands on the request only.
    const lateService = new ApprovalService({ store: lateStore, ttlMs: 600_000, sweepIntervalMs: 0, now: () => nowValue });
    late.bindApprovals(lateService);
    await lateStore.upsertPendingSkillReview('alpha', DIGEST, 'suspicious', '[]', nowValue);
    await late.requestReview('alpha', DIGEST, FINDINGS);
    await lateService.approve((await lateService.list({ status: 'pending' }))[0]!.id, 'alice');
    expect(await late.requestReview('alpha', DIGEST, FINDINGS)).toBe('open');
    expect((await lateStore.getSkillReview('alpha', DIGEST))?.status).toBe('approved');
  });

  it('leaves suspicious content rejected when approvals are unavailable', async () => {
    const offline = new SkillReviewCoordinator({ reviews: store, now: () => nowValue });
    expect(await offline.requestReview('alpha', DIGEST, FINDINGS)).toBe(false);
    expect(await service.list({ status: 'pending' })).toHaveLength(0);
    expect((await store.getSkillReview('alpha', DIGEST))?.status).toBe('pending');
  });

  it('honours a rejection recorded on the approval before the hook was bound', async () => {
    await store.upsertPendingSkillReview('beta', DIGEST, 'suspicious', '[]', nowValue);
    const created = await service.requestSystemApproval({
      tool: SKILL_REVIEW_TOOL,
      argv: ['skill:beta'],
      rule: 'skill_review',
      matched: DIGEST.slice(0, 23),
      profile: 'system',
      tokenId: 'system',
      cwd: '/skill-review',
    });
    await store.setSkillReviewApprovalId('beta', DIGEST, created.id);
    await service.reject(created.id, 'alice');
    const row = await store.getSkillReview('beta', DIGEST);
    expect(row?.status).toBe('rejected');
    expect(await coord.requestReview('beta', DIGEST, FINDINGS)).toBe('open');
    expect(await service.list({ status: 'pending' })).toHaveLength(0);
  });
  describe('onDecided observer', () => {
    async function build(onDecided: (info: unknown) => void) {
      const obsStore = await SplicedockStore.open(':memory:');
      const obsCoord = new SkillReviewCoordinator({ reviews: obsStore, now: () => nowValue, onDecided });
      const obsService = new ApprovalService({
        store: obsStore,
        ttlMs: 600_000,
        sweepIntervalMs: 0,
        now: () => nowValue,
        onDecision: async (info) => { await obsCoord.onDecision(info); },
      });
      obsCoord.bindApprovals(obsService);
      await obsStore.upsertPendingSkillReview('alpha', DIGEST, 'suspicious', '[]', nowValue);
      return { obsStore, obsCoord, obsService };
    }

    it('reports a stored decision once', async () => {
      const seen: unknown[] = [];
      const { obsCoord, obsService } = await build((info) => seen.push(info));
      await obsCoord.requestReview('alpha', DIGEST, FINDINGS);
      const id = (await obsService.list({ status: 'pending' }))[0]!.id;
      await obsService.approve(id, 'alice');
      expect(seen).toEqual([{ path: 'alpha', digest: DIGEST, decision: 'approved', by: 'alice' }]);
    });

    it('still stores the decision when the observer throws', async () => {
      const { obsStore, obsCoord, obsService } = await build(() => {
        throw new Error('boom');
      });
      const obsRefresh = vi.fn(async () => []);
      obsCoord.bindRegistry({ refresh: obsRefresh } as unknown as SkillRegistry);
      await obsCoord.requestReview('alpha', DIGEST, FINDINGS);
      const id = (await obsService.list({ status: 'pending' }))[0]!.id;
      expect(await obsService.reject(id, 'bob')).toBe(true);
      expect((await obsStore.getSkillReview('alpha', DIGEST))?.status).toBe('rejected');
      expect(obsRefresh).toHaveBeenCalled();
    });

    it('reports a rejection recovered from the approval row', async () => {
      const seen: unknown[] = [];
      const obsStore = await SplicedockStore.open(':memory:');
      const obsCoord = new SkillReviewCoordinator({ reviews: obsStore, now: () => nowValue, onDecided: (i) => seen.push(i) });
      // No onDecision hook: the rejection lands on the approval row only.
      const obsService = new ApprovalService({ store: obsStore, ttlMs: 600_000, sweepIntervalMs: 0, now: () => nowValue });
      obsCoord.bindApprovals(obsService);
      await obsStore.upsertPendingSkillReview('beta', DIGEST, 'suspicious', '[]', nowValue);
      await obsCoord.requestReview('beta', DIGEST, FINDINGS);
      const id = (await obsService.list({ status: 'pending' }))[0]!.id;
      await obsService.reject(id, 'alice');
      expect(await obsCoord.requestReview('beta', DIGEST, FINDINGS)).toBe('open');
      expect(seen).toEqual([{ path: 'beta', digest: DIGEST, decision: 'rejected', by: null }]);
    });
  });
});
