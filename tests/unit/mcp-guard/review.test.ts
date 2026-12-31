import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import { createReviewService } from '../../../src/services/mcp-guard/review.js';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';

describe('review service', () => {
  let raw: Database.Database;
  let repo: McpGuardRepository;
  const now = () => 100;
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createMcpGuardStore(db);
    await repo.advanceGeneration('mcp_proxy:a', 'd1', 1);
    await repo.openReview('mcp_proxy:a', 'd1', 'f1', 1);
  });
  afterEach(() => raw.close());

  it('lists only pending reviews', async () => {
    await repo.advanceGeneration('mcp_proxy:b', 'd9', 2);
    await repo.openReview('mcp_proxy:b', 'd9', 'f9', 2);
    await repo.decideReview('mcp_proxy:b', 'd9', 'f9', 'rejected', 'x', 3);
    const svc = createReviewService({ repo, now });
    const list = await svc.listPending();
    expect(list.map(r => r.subjectKey)).toEqual(['mcp_proxy:a']);
  });

  it('approves a current review exactly once', async () => {
    const svc = createReviewService({ repo, now });
    const first = await svc.decide({ subjectKey: 'mcp_proxy:a', subjectDigest: 'd1', findingsDigest: 'f1', status: 'approved', by: 'alice' });
    const second = await svc.decide({ subjectKey: 'mcp_proxy:a', subjectDigest: 'd1', findingsDigest: 'f1', status: 'rejected', by: 'bob' });
    expect(first).toBe('decided');
    expect(second).toBe('already-decided');
    const row = await repo.getReview('mcp_proxy:a', 'd1', 'f1');
    expect(row?.status).toBe('approved');
    expect(row?.decidedBy).toBe('alice');
  });

  it('calls onDecided only after a decision actually lands (so a rejection re-assesses a live upstream)', async () => {
    const calls: unknown[] = [];
    const svc = createReviewService({ repo, now, onDecided: decision => { calls.push(decision); } });
    const input = { subjectKey: 'mcp_proxy:a', subjectDigest: 'd1', findingsDigest: 'f1', by: 'alice' } as const;
    expect(await svc.decide({ ...input, status: 'rejected' })).toBe('decided');
    expect(await svc.decide({ ...input, status: 'approved' })).toBe('already-decided');
    expect(calls).toEqual([{ ...input, status: 'rejected' }]);
  });

  it('a throwing onDecided does not turn a landed decision into a failure', async () => {
    const svc = createReviewService({ repo, now, onDecided: () => { throw new Error('probe down'); } });
    expect(await svc.decide({ subjectKey: 'mcp_proxy:a', subjectDigest: 'd1', findingsDigest: 'f1', status: 'approved', by: 'alice' })).toBe('decided');
  });

  it('refuses a decision on a stale subject digest', async () => {
    await repo.advanceGeneration('mcp_proxy:a', 'd2', 5);
    const svc = createReviewService({ repo, now });
    const r = await svc.decide({ subjectKey: 'mcp_proxy:a', subjectDigest: 'd1', findingsDigest: 'f1', status: 'approved', by: 'alice' });
    expect(r).toBe('stale');
    expect((await repo.getReview('mcp_proxy:a', 'd1', 'f1'))?.status).toBe('pending');
  });

  it('reports unknown reviews and rejects an empty approver', async () => {
    const svc = createReviewService({ repo, now });
    expect(await svc.decide({ subjectKey: 'zz', subjectDigest: 'd', findingsDigest: 'f', status: 'approved', by: 'a' })).toBe('not-found');
    await expect(svc.decide({ subjectKey: 'mcp_proxy:a', subjectDigest: 'd1', findingsDigest: 'f1', status: 'approved', by: ' ' })).rejects.toThrow(/approver/);
  });

  it('refuses a decision atomically when the subject digest moved on', async () => {
    await repo.advanceGeneration('mcp_proxy:a', 'd2', 5);
    expect(await repo.decideReview('mcp_proxy:a', 'd1', 'f1', 'approved', 'alice', 6)).toBe(false);
    expect((await repo.getReview('mcp_proxy:a', 'd1', 'f1'))?.status).toBe('pending');
  });
});
