import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';

describe('SplicedockStore skill_reviews', () => {
  let store: SplicedockStore;

  beforeEach(async () => { store = await SplicedockStore.open(':memory:'); });
  afterEach(async () => { await store.close(); });

  it('starts empty', async () => {
    expect(await store.listSkillReviews()).toEqual([]);
    expect(await store.getSkillReview('a', 'd')).toBeNull();
  });

  it('upserts a pending review and reads it back', async () => {
    const row = await store.upsertPendingSkillReview('skills/a/SKILL.md', 'sha256:abc', 'clean', '[]', 1000);
    expect(row).toEqual({
      skill_path: 'skills/a/SKILL.md',
      aggregate_digest: 'sha256:abc',
      verdict: 'clean',
      findings_json: '[]',
      status: 'pending',
      approval_id: null,
      decided_by: null,
      decided_at: null,
      created_at: 1000,
    });
    expect(await store.getSkillReview('skills/a/SKILL.md', 'sha256:abc')).toEqual(row);
  });

  it('upsertPending is idempotent: no duplicate, returns the existing row unchanged', async () => {
    const first = await store.upsertPendingSkillReview('a', 'd', 'clean', '[]', 1000);
    const again = await store.upsertPendingSkillReview('a', 'd', 'dangerous', '[{"ruleId":"x"}]', 2000);
    expect(again).toEqual(first);
    expect(await store.listSkillReviews()).toHaveLength(1);
  });

  it('upsertPending does not reopen an already decided row', async () => {
    await store.upsertPendingSkillReview('a', 'd', 'clean', '[]', 1000);
    expect(await store.decideSkillReview('a', 'd', 'approved', 'me', 1500)).toBe(true);
    const again = await store.upsertPendingSkillReview('a', 'd', 'clean', '[]', 2000);
    expect(again.status).toBe('approved');
  });

  it('setSkillReviewApprovalId updates a row and reports whether one matched', async () => {
    await store.upsertPendingSkillReview('a', 'd', 'clean', '[]', 1000);
    expect(await store.setSkillReviewApprovalId('a', 'd', 'appr-1')).toBe(true);
    expect((await store.getSkillReview('a', 'd'))!.approval_id).toBe('appr-1');
    expect(await store.setSkillReviewApprovalId('missing', 'd', 'appr-1')).toBe(false);
  });

  it('decide only moves a pending row, and only once', async () => {
    await store.upsertPendingSkillReview('a', 'd', 'clean', '[]', 1000);
    expect(await store.decideSkillReview('a', 'd', 'approved', 'alice', 1500)).toBe(true);
    expect(await store.getSkillReview('a', 'd')).toMatchObject({
      status: 'approved', decided_by: 'alice', decided_at: 1500,
    });
    expect(await store.decideSkillReview('a', 'd', 'rejected', 'bob', 1600)).toBe(false);
    expect((await store.getSkillReview('a', 'd'))!.status).toBe('approved');
    expect(await store.decideSkillReview('missing', 'd', 'approved', 'bob', 1600)).toBe(false);
  });

  it('updateSkillReviewScan rewrites verdict and findings of a pending row only', async () => {
    await store.upsertPendingSkillReview('a', 'd', 'clean', '[]', 1000);
    expect(await store.updateSkillReviewScan('a', 'd', 'suspicious', '[{"ruleId":"x"}]')).toBe(true);
    expect(await store.getSkillReview('a', 'd')).toMatchObject({
      verdict: 'suspicious', findings_json: '[{"ruleId":"x"}]', status: 'pending', created_at: 1000,
    });
    await store.decideSkillReview('a', 'd', 'approved', 'me', 1500);
    expect(await store.updateSkillReviewScan('a', 'd', 'dangerous', '[]')).toBe(false);
    expect((await store.getSkillReview('a', 'd'))!.verdict).toBe('suspicious');
    expect(await store.updateSkillReviewScan('missing', 'd', 'dangerous', '[]')).toBe(false);
  });

  it('lists reviews, optionally filtered by status, newest first', async () => {
    await store.upsertPendingSkillReview('a', 'd1', 'clean', '[]', 1000);
    await store.upsertPendingSkillReview('b', 'd2', 'suspicious', '[]', 2000);
    await store.decideSkillReview('b', 'd2', 'rejected', 'me', 3000);
    expect((await store.listSkillReviews()).map(r => r.skill_path)).toEqual(['b', 'a']);
    expect((await store.listSkillReviews({ status: 'pending' })).map(r => r.skill_path)).toEqual(['a']);
    expect((await store.listSkillReviews({ status: 'rejected' })).map(r => r.skill_path)).toEqual(['b']);
    expect(await store.listSkillReviews({ status: 'approved' })).toEqual([]);
  });

  it('persists across a close and reopen', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'splicedock-skill-reviews-')), 'db.sqlite');
    const first = await SplicedockStore.open(path);
    await first.upsertPendingSkillReview('a', 'd', 'clean', '[]', 1234);
    await first.close();

    const reopened = await SplicedockStore.open(path);
    expect(await reopened.getSkillReview('a', 'd')).toMatchObject({
      verdict: 'clean', status: 'pending', created_at: 1234,
    });
    await reopened.close();
  });
});
