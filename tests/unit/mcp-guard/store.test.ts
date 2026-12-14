import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';

describe('mcp guard store (sqlite)', () => {
  let raw: Database.Database;
  let repo: McpGuardRepository;
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createMcpGuardStore(db);
  });
  afterEach(() => raw.close());

  it('advances generation only when the digest changes', async () => {
    const a = await repo.advanceGeneration('s', 'd1', 1);
    const same = await repo.advanceGeneration('s', 'd1', 2);
    const b = await repo.advanceGeneration('s', 'd2', 3);
    expect([a.generation, same.generation, b.generation]).toEqual([1, 1, 2]);
  });

  it('admits at the current generation and refuses a stale one', async () => {
    const g1 = await repo.advanceGeneration('s', 'd1', 1);
    expect(await repo.admitIfCurrent('s', 'd1', g1.generation, 'a1', 2)).toBe(true);
    expect(await repo.isAdmitted('s', 'd1')).toBe(true);
    const g2 = await repo.advanceGeneration('s', 'd2', 3);
    expect(await repo.isAdmitted('s', 'd2')).toBe(false);
    expect(await repo.admitIfCurrent('s', 'd1', g1.generation, 'a1', 4)).toBe(false);
    expect(await repo.admitIfCurrent('s', 'd2', g2.generation, 'a2', 5)).toBe(true);
  });

  it('refuses admission of an unknown subject', async () => {
    expect(await repo.admitIfCurrent('nope', 'd', 1, 'a', 1)).toBe(false);
  });

  it('logs each successful admission', async () => {
    const g = await repo.advanceGeneration('s', 'd', 1);
    await repo.admitIfCurrent('s', 'd', g.generation, 'a1', 2);
    await repo.admitIfCurrent('s', 'd', g.generation + 5, 'a2', 3);
    expect(raw.prepare('SELECT count(*) AS n FROM mcp_admissions').get()).toEqual({ n: 1 });
  });

  it('decides a review exactly once', async () => {
    await repo.advanceGeneration('s', 'd', 1);
    const r = await repo.openReview('s', 'd', 'f', 1);
    expect(r.status).toBe('pending');
    expect(await repo.decideReview('s', 'd', 'f', 'approved', 'op', 2)).toBe(true);
    expect(await repo.decideReview('s', 'd', 'f', 'rejected', 'op2', 3)).toBe(false);
    expect(await repo.getReview('s', 'd', 'f')).toMatchObject({ status: 'approved', decidedBy: 'op', decidedAt: 2 });
    expect((await repo.openReview('s', 'd', 'f', 9)).status).toBe('approved');
  });

  it('stores findings with the review and supersedes a pending review when only the findings change', async () => {
    await repo.advanceGeneration('s', 'd', 1);
    const first = await repo.openReview('s', 'd', 'f1', 1, '{"a":1}');
    expect(first.findingsJson).toBe('{"a":1}');
    await repo.openReview('s', 'd', 'f2', 2, '{"a":2}');
    expect(await repo.getReview('s', 'd', 'f1')).toMatchObject({ status: 'superseded' });
    expect(await repo.decideReview('s', 'd', 'f1', 'approved', 'op', 3)).toBe(false);
    expect((await repo.listReviews('pending')).map(r => r.findingsDigest)).toEqual(['f2']);
    expect(await repo.decideReview('s', 'd', 'f2', 'approved', 'op', 4)).toBe(true);
    await repo.openReview('s', 'd', 'f1', 5, '{"a":1}');
    expect(await repo.getReview('s', 'd', 'f1')).toMatchObject({ status: 'pending' });
  });

  it('stores assessments', async () => {
    await repo.insertAssessment({
      id: 'a', subjectKey: 's', subjectDigest: 'd', generation: 1, verdict: 'safe', action: 'admit', findingsJson: '[]', createdAt: 1,
    });
    expect(raw.prepare('SELECT verdict FROM mcp_assessments WHERE id = ?').get('a')).toEqual({ verdict: 'safe' });
  });

  it('sensitivity expires and never shortens', async () => {
    const k = { profile: 'p', agent: 'a', tokenId: 't' };
    expect(await repo.isSensitive(k, 1)).toBe(false);
    await repo.markSensitive(k, 100);
    await repo.markSensitive(k, 50);
    expect(await repo.isSensitive(k, 99)).toBe(true);
    expect(await repo.isSensitive(k, 100)).toBe(false);
    expect(await repo.isSensitive({ ...k, tokenId: 'other' }, 1)).toBe(false);
  });

  it('stores the admitted evidence, refreshes it by compare-and-set, and clears it on revoke', async () => {
    const g = await repo.advanceGeneration('s', 'd1', 1);
    expect(await repo.admitIfCurrent('s', 'd1', g.generation, 'a1', 2, 'src:1')).toBe(true);
    expect((await repo.getGeneration('s'))?.admittedEvidence).toBe('src:1');
    expect(await repo.refreshEvidence('s', 'd1', g.generation, 'src:2')).toBe(true);
    expect((await repo.getGeneration('s'))?.admittedEvidence).toBe('src:2');
    expect(await repo.refreshEvidence('s', 'd1', g.generation + 1, 'src:3')).toBe(false);
    expect(await repo.revokeIfCurrent('s', 'd1', g.generation, 'src:2', 5)).toBe(true);
    expect((await repo.getGeneration('s'))?.admittedEvidence).toBeNull();
  });

  it('revokeIfCurrent is a no-op unless digest, generation and bound evidence all still match', async () => {
    const g = await repo.advanceGeneration('s', 'd1', 1);
    await repo.admitIfCurrent('s', 'd1', g.generation, 'a1', 2, 'src:1');
    expect(await repo.revokeIfCurrent('s', 'd1', g.generation, 'src:0', 3)).toBe(false);      // evidence moved on
    expect(await repo.revokeIfCurrent('s', 'd1', g.generation, null, 3)).toBe(false);         // null is not 'src:1'
    expect(await repo.revokeIfCurrent('s', 'd2', g.generation, 'src:1', 3)).toBe(false);      // other digest
    expect(await repo.revokeIfCurrent('s', 'd1', g.generation + 1, 'src:1', 3)).toBe(false);  // other generation
    expect((await repo.getGeneration('s'))?.admittedEvidence).toBe('src:1');
    expect(await repo.isAdmitted('s', 'd1')).toBe(true);
    expect(await repo.revokeIfCurrent('s', 'd1', g.generation, 'src:1', 4)).toBe(true);
    expect(await repo.isAdmitted('s', 'd1')).toBe(false);
    expect(await repo.revokeIfCurrent('s', 'd1', g.generation, null, 5)).toBe(false);         // nothing admitted any more
    // An admission bound with no evidence is matched by null.
    const g2 = await repo.advanceGeneration('t', 'd1', 1);
    await repo.admitIfCurrent('t', 'd1', g2.generation, 'a2', 2, null);
    expect(await repo.revokeIfCurrent('t', 'd1', g2.generation, null, 3)).toBe(true);
  });
});
