import { expect, it } from 'vitest';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';
import type { SqlDb } from '../../../src/contracts/outbound/sql/database.js';

/**
 * Which manifest the next version of a subject is compared with. Shared by the sqlite and the Postgres suites, with other subject
 * keys in each case.
 */
export function registerApprovedCases(getRepo: () => McpGuardRepository, getDb: () => SqlDb): void {
  const open = async (key: string, digest: string, now: number, manifest?: string, findings = 'f'): Promise<void> => {
    const { assessmentSeq } = await getRepo().advanceGeneration(key, digest, now);
    expect(await getRepo().openReviewIfLatest(key, digest, findings, now, `{"at":${now}}`, assessmentSeq, manifest)).toMatchObject({ status: 'pending', findingsJson: `{"at":${now}}` });
  };
  const kept = async (key: string): Promise<Record<string, string | null>> => {
    const rows = (await getDb().prepare('SELECT subject_digest, manifest_json FROM mcp_reviews WHERE subject_key = ?').all(key)) as { subject_digest: string; manifest_json: string | null }[];
    return Object.fromEntries(rows.map(row => [row.subject_digest, row.manifest_json]));
  };

  it('returns the version that was approved last, and keeps no other manifest than the one that waits', async () => {
    const [repo, key] = [getRepo(), 'approved-last'];
    expect(await repo.lastApproved(key)).toBeNull();
    await open(key, 'd1', 1, 'm1');
    expect(await repo.lastApproved(key)).toBeNull();
    expect(await repo.decideReview(key, 'd1', 'f', 'approved', 'op', 2)).toBe(true);
    expect(await repo.lastApproved(key)).toEqual({ decidedAt: 2, manifestJson: 'm1' });
    await open(key, 'd2', 3, 'm2');
    expect(await repo.lastApproved(key)).toEqual({ decidedAt: 2, manifestJson: 'm1' });
    await open(key, 'd3', 4, 'm3'); // d2 is superseded and nobody will need it
    expect(await kept(key)).toEqual({ d1: 'm1', d2: null, d3: 'm3' });
    expect(await repo.decideReview(key, 'd3', 'f', 'approved', 'op', 5)).toBe(true);
    expect(await repo.lastApproved(key)).toEqual({ decidedAt: 5, manifestJson: 'm3' });
    expect(await kept(key)).toEqual({ d1: null, d2: null, d3: 'm3' });
  });

  it('forgets a rejected version and compares with the approved one before it', async () => {
    const [repo, key] = [getRepo(), 'approved-rejected'];
    await open(key, 'd1', 1, 'm1');
    await repo.decideReview(key, 'd1', 'f', 'approved', 'op', 2);
    await open(key, 'd2', 3, 'm2');
    expect(await repo.decideReview(key, 'd2', 'f', 'rejected', 'op', 4)).toBe(true);
    expect(await kept(key)).toEqual({ d1: 'm1', d2: null });
    expect(await repo.lastApproved(key)).toEqual({ decidedAt: 2, manifestJson: 'm1' });
  });

  it('writes a review again when it comes back, because another version may have been approved since', async () => {
    const [repo, key] = [getRepo(), 'approved-again'];
    await open(key, 'd1', 1, 'm1');
    await open(key, 'd2', 2, 'm2');
    await repo.decideReview(key, 'd2', 'f', 'approved', 'op', 3);
    await open(key, 'd1', 4, 'm1');
    expect(await kept(key)).toEqual({ d1: 'm1', d2: 'm2' });
    // One that is still open stays as it is.
    const { assessmentSeq } = await repo.advanceGeneration(key, 'd1', 5);
    expect(await repo.openReviewIfLatest(key, 'd1', 'f', 5, '{"at":5}', assessmentSeq)).toMatchObject({ findingsJson: '{"at":4}' });
    expect(await kept(key)).toEqual({ d1: 'm1', d2: 'm2' });
  });

  it('says that an approved version has no manifest, instead of going back to an older one', async () => {
    const [repo, key] = [getRepo(), 'approved-long'];
    await open(key, 'd1', 1, 'm1');
    await repo.decideReview(key, 'd1', 'f', 'approved', 'op', 2);
    await open(key, 'd2', 3); // too long, or from before manifests were kept
    await repo.decideReview(key, 'd2', 'f', 'approved', 'op', 4);
    expect(await repo.lastApproved(key)).toEqual({ decidedAt: 4, manifestJson: null });
  });

  it('keeps the manifest of a version later that was approved without one, and of no other', async () => {
    const [repo, key] = [getRepo(), 'approved-later'];
    await open(key, 'd1', 1);
    await repo.keepApproved(key, 'd1', 'm1'); // nobody has approved it yet
    await repo.decideReview(key, 'd1', 'f', 'approved', 'op', 2);
    await open(key, 'd2', 3);
    await repo.decideReview(key, 'd2', 'f', 'approved', 'op', 4);
    await repo.keepApproved(key, 'd1', 'm1'); // not the last one
    expect(await kept(key)).toEqual({ d1: null, d2: null });
    await repo.keepApproved(key, 'd2', 'm2');
    await repo.keepApproved(key, 'd2', 'other'); // there is one
    expect(await kept(key)).toEqual({ d1: null, d2: 'm2' });
  });
}
