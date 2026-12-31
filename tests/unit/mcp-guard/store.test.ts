import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import { registerApprovedCases } from './store-approved-cases.js';
import { registerSeqCases } from './store-seq-cases.js';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';

describe('mcp guard store (sqlite)', () => {
  let raw: Database.Database;
  let db: ReturnType<typeof sqliteDb>;
  let repo: McpGuardRepository;
  beforeEach(async () => {
    raw = new Database(':memory:');
    db = sqliteDb(raw);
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
    expect(await repo.admitIfCurrent('s', 'd1', g1.assessmentSeq, 'a1', 2)).toBe(true);
    expect(await repo.isAdmitted('s', 'd1')).toBe(true);
    const g2 = await repo.advanceGeneration('s', 'd2', 3);
    expect(await repo.isAdmitted('s', 'd2')).toBe(false);
    expect(await repo.admitIfCurrent('s', 'd1', g1.assessmentSeq, 'a1', 4)).toBe(false);
    expect(await repo.admitIfCurrent('s', 'd2', g2.assessmentSeq, 'a2', 5)).toBe(true);
  });

  it('refuses admission of an unknown subject', async () => {
    expect(await repo.admitIfCurrent('nope', 'd', 1, 'a', 1)).toBe(false);
  });

  it('logs each successful admission', async () => {
    const g = await repo.advanceGeneration('s', 'd', 1);
    await repo.admitIfCurrent('s', 'd', g.assessmentSeq, 'a1', 2);
    await repo.admitIfCurrent('s', 'other', g.assessmentSeq + 5, 'a2', 3);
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

  it('stores the admitted evidence, refreshes it, and clears it on revoke', async () => {
    const g = await repo.advanceGeneration('s', 'd1', 1);
    expect(await repo.admitIfCurrent('s', 'd1', g.assessmentSeq, 'a1', 2, 'src:1')).toBe(true);
    expect((await repo.getGeneration('s'))?.admittedEvidence).toBe('src:1');
    expect(await repo.refreshEvidence('s', 'd1', g.assessmentSeq, 'src:2')).toBe(true);
    expect((await repo.getGeneration('s'))?.admittedEvidence).toBe('src:2');
    expect(await repo.refreshEvidence('s', 'other', g.assessmentSeq, 'src:3')).toBe(false);
    expect(await repo.revokeIfCurrent('s', 'd1', g.assessmentSeq, 5)).toBe(true);
    expect((await repo.getGeneration('s'))?.admittedEvidence).toBeNull();
  });

  describe('assessment sequence', () => { registerSeqCases(() => repo); });
  describe('approved version', () => { registerApprovedCases(() => repo, () => db); });

  it('migrates an older mcp_reviews table, whose reviews have no manifest', async () => {
    const old = new Database(':memory:');
    old.exec(`CREATE TABLE mcp_reviews (subject_key TEXT NOT NULL, subject_digest TEXT NOT NULL, findings_digest TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', decided_by TEXT, decided_at INTEGER, created_at INTEGER NOT NULL, PRIMARY KEY (subject_key, subject_digest, findings_digest));
      INSERT INTO mcp_reviews VALUES ('legacy','d','f','approved','op',3,1);`);
    const migrated = sqliteDb(old);
    await migrateSqlite(migrated);
    await migrateSqlite(migrated);
    expect(await createMcpGuardStore(migrated).lastApproved('legacy')).toEqual({ decidedAt: 3, manifestJson: null });
    old.close();
  });

  it('migrates an older mcp_generations table without the sequence columns (defaults to 0)', async () => {
    const old = new Database(':memory:');
    old.exec(`CREATE TABLE mcp_generations (subject_key TEXT PRIMARY KEY, subject_digest TEXT NOT NULL, generation INTEGER NOT NULL,
      admitted_generation INTEGER, admitted_assessment_id TEXT, updated_at INTEGER NOT NULL);
      INSERT INTO mcp_generations VALUES ('legacy','d',3,3,'a',1);`);
    const db = sqliteDb(old);
    await migrateSqlite(db);
    const r = createMcpGuardStore(db);
    expect(await r.getGeneration('legacy')).toMatchObject({ generation: 3, assessmentSeq: 0, appliedSeq: 0 });
    expect(await r.advanceGeneration('legacy', 'd', 2)).toMatchObject({ generation: 3, assessmentSeq: 1 });
    old.close();
  });
});
