import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { startPglite } from '../../helpers/pglite-server.js';

let srv: Awaited<ReturnType<typeof startPglite>>;
let store: SplicedockStore;

beforeAll(async () => {
  srv = await startPglite();
  store = await SplicedockStore.open(srv.dsn);
}, 60_000);
afterAll(async () => { await store?.close(); await srv?.stop(); });

describe('SplicedockStore skill_reviews on Postgres (PGlite parity)', () => {
  it('migrates idempotently: reopening an already-migrated DB works', async () => {
    await store.close();
    const again = await SplicedockStore.open(srv.dsn);
    await again.close();
    store = await SplicedockStore.open(srv.dsn);
  });

  it('upsertPending is idempotent and decide only moves a pending row', async () => {
    const first = await store.upsertPendingSkillReview('skills/p/SKILL.md', 'sha256:d', 'clean', '[]', 1000);
    expect(first.status).toBe('pending');
    const again = await store.upsertPendingSkillReview('skills/p/SKILL.md', 'sha256:d', 'suspicious', '[1]', 2000);
    expect(again).toEqual(first);
    expect(await store.setSkillReviewApprovalId('skills/p/SKILL.md', 'sha256:d', 'appr-1')).toBe(true);
    expect(await store.decideSkillReview('skills/p/SKILL.md', 'sha256:d', 'approved', 'me', 1500)).toBe(true);
    expect(await store.decideSkillReview('skills/p/SKILL.md', 'sha256:d', 'rejected', 'me', 1600)).toBe(false);
    expect(await store.getSkillReview('skills/p/SKILL.md', 'sha256:d')).toMatchObject({
      status: 'approved', decided_by: 'me', approval_id: 'appr-1',
    });
  });

  it('returns BIGINT columns as numbers', async () => {
    const row = (await store.getSkillReview('skills/p/SKILL.md', 'sha256:d'))!;
    expect(typeof row.created_at).toBe('number');
    expect(typeof row.decided_at).toBe('number');
  });

  it('filters list by status', async () => {
    const rejected = await store.listSkillReviews({ status: 'rejected' });
    expect(rejected).toEqual([]);
    expect((await store.listSkillReviews({ status: 'approved' })).map(r => r.skill_path))
      .toEqual(['skills/p/SKILL.md']);
  });

  it('updateSkillReviewScan rewrites a pending row only', async () => {
    await store.upsertPendingSkillReview('skills/u/SKILL.md', 'sha256:u', 'clean', '[]', 1000);
    expect(await store.updateSkillReviewScan('skills/u/SKILL.md', 'sha256:u', 'suspicious', '[1]')).toBe(true);
    expect(await store.getSkillReview('skills/u/SKILL.md', 'sha256:u')).toMatchObject({
      verdict: 'suspicious', findings_json: '[1]', status: 'pending',
    });
    await store.decideSkillReview('skills/u/SKILL.md', 'sha256:u', 'rejected', 'me', 1500);
    expect(await store.updateSkillReviewScan('skills/u/SKILL.md', 'sha256:u', 'dangerous', '[]')).toBe(false);
  });
});
