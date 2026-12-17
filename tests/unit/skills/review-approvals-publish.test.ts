// A review decision must reach sibling replicas: the deciding pod rescans
// locally, then announces `skills` so the others do the same.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { ApprovalService } from '../../../src/services/approvals/base.js';
import type { SkillRegistry } from '../../../src/services/skills/base.js';
import { SkillReviewCoordinator } from '../../../src/services/skills/review-approvals.js';
import type { Finding } from '../../../src/services/skills/scan/index.js';
import type { InvalidationKind } from '../../../src/contracts/outbound/invalidation/bus.js';

const DIGEST = `sha256:${'b'.repeat(64)}`;
const FINDINGS: Finding[] = [{ ruleId: 'suspicious-unicode', severity: 'medium', file: 'SKILL.md', line: 1, excerpt: 'x' }];

describe('SkillReviewCoordinator cross-replica publish', () => {
  let store: SplicedockStore;
  let service: ApprovalService;
  let coord: SkillReviewCoordinator;
  let publish: ReturnType<typeof vi.fn<(kind: InvalidationKind, key?: string) => Promise<void>>>;

  async function pendingId(): Promise<string> {
    await coord.requestReview('alpha', DIGEST, FINDINGS);
    return (await service.list({ status: 'pending' }))[0]!.id;
  }

  beforeEach(async () => {
    store = await SplicedockStore.open(':memory:');
    publish = vi.fn(async () => {});
    coord = new SkillReviewCoordinator({ reviews: store });
    service = new ApprovalService({
      store, ttlMs: 600_000, sweepIntervalMs: 0,
      onDecision: async (info) => { await coord.onDecision(info); },
    });
    coord.bindApprovals(service);
    await store.upsertPendingSkillReview('alpha', DIGEST, 'suspicious', JSON.stringify(FINDINGS), Date.now());
  });

  it('publishes `skills` after an approval, once the local rescan finished', async () => {
    const order: string[] = [];
    coord.bindRegistry({ refresh: async () => { order.push('refresh'); return []; } } as unknown as SkillRegistry);
    publish.mockImplementation(async () => { order.push('publish'); });
    coord.bindPublisher({ publish });
    expect(await service.approve(await pendingId(), 'alice')).toBe(true);
    expect(publish).toHaveBeenCalledExactlyOnceWith('skills');
    expect(order).toEqual(['refresh', 'publish']);
  });

  it('publishes `skills` after a rejection', async () => {
    coord.bindRegistry({ refresh: async () => [] } as unknown as SkillRegistry);
    coord.bindPublisher({ publish });
    expect(await service.reject(await pendingId(), 'bob')).toBe(true);
    expect(publish).toHaveBeenCalledExactlyOnceWith('skills');
  });

  it('still publishes when the local rescan throws, so siblings do not stay stale', async () => {
    coord.bindRegistry({ refresh: async () => { throw new Error('disk gone'); } } as unknown as SkillRegistry);
    coord.bindPublisher({ publish });
    expect(await service.approve(await pendingId(), 'alice')).toBe(true);
    expect(publish).toHaveBeenCalledExactlyOnceWith('skills');
  });

  it('does not publish for a decision that changed nothing', async () => {
    coord.bindRegistry({ refresh: async () => [] } as unknown as SkillRegistry);
    coord.bindPublisher({ publish });
    expect(await coord.onDecision({ id: 'not-a-review', tool: 'something_else', decision: 'approved', by: 'x' } as never)).toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });

  it('works without a publisher (SQLite / single replica)', async () => {
    coord.bindRegistry({ refresh: async () => [] } as unknown as SkillRegistry);
    expect(await service.approve(await pendingId(), 'alice')).toBe(true);
  });
});
