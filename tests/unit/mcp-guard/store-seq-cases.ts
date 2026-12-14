import { expect, it } from 'vitest';
import type { McpGuardRepository } from '../../../src/contracts/outbound/mcp-guard.js';

/**
 * Sequence semantics of the admission store (ADR 0017), shared by the sqlite and the Postgres suites.
 * Each assessment takes a sequence at START (advanceGeneration); admit / refresh / revoke only apply while
 * no newer-started assessment has applied, so the assessment that started last wins in either finish order.
 * Subject keys are unique per case because the Postgres suite shares one schema.
 */
export function registerSeqCases(getRepo: () => McpGuardRepository): void {
  it('hands out a strictly increasing sequence per subject, also for an unchanged digest', async () => {
    const repo = getRepo();
    const a = await repo.advanceGeneration('seq-inc', 'd1', 1);
    const b = await repo.advanceGeneration('seq-inc', 'd1', 2);
    const c = await repo.advanceGeneration('seq-inc', 'd2', 3);
    expect([a.assessmentSeq, b.assessmentSeq, c.assessmentSeq]).toEqual([1, 2, 3]);
    expect([a.generation, b.generation, c.generation]).toEqual([1, 1, 2]);
    expect(c.appliedSeq).toBe(0);
  });

  it('an older allow cannot admit past a newer hold that applied first (not yet admitted)', async () => {
    const repo = getRepo();
    const older = await repo.advanceGeneration('seq-a1', 'd', 1);
    const newer = await repo.advanceGeneration('seq-a1', 'd', 2);
    await repo.revokeIfCurrent('seq-a1', 'd', newer.assessmentSeq, 3); // the newer hold lands first
    expect(await repo.admitIfCurrent('seq-a1', 'd', older.assessmentSeq, 'old-allow', 4, 'ev')).toBe(false);
    expect(await repo.isAdmitted('seq-a1', 'd')).toBe(false);
  });

  it('a newer hold still revokes when an older allow already admitted (older allow finished first)', async () => {
    const repo = getRepo();
    const older = await repo.advanceGeneration('seq-a2', 'd', 1);
    const newer = await repo.advanceGeneration('seq-a2', 'd', 2);
    expect(await repo.admitIfCurrent('seq-a2', 'd', older.assessmentSeq, 'old-allow', 3, 'ev')).toBe(true);
    expect(await repo.revokeIfCurrent('seq-a2', 'd', newer.assessmentSeq, 4)).toBe(true);
    expect(await repo.isAdmitted('seq-a2', 'd')).toBe(false);
    expect((await repo.getGeneration('seq-a2'))?.admittedEvidence).toBeNull();
  });

  it('a newer hold still revokes an older allow that bound a newer revision (finding: fail-open)', async () => {
    const repo = getRepo();
    const base = await repo.advanceGeneration('seq-a3', 'd', 1);
    await repo.admitIfCurrent('seq-a3', 'd', base.assessmentSeq, 'a0', 2, 'rev:1');
    const older = await repo.advanceGeneration('seq-a3', 'd', 3);
    const newer = await repo.advanceGeneration('seq-a3', 'd', 4);
    // the older allow re-binds the admission to a newer revision before the newer hold reports
    expect(await repo.refreshEvidence('seq-a3', 'd', older.assessmentSeq, 'rev:2')).toBe(true);
    expect(await repo.revokeIfCurrent('seq-a3', 'd', newer.assessmentSeq, 5)).toBe(true);
    expect(await repo.isAdmitted('seq-a3', 'd')).toBe(false);
  });

  it('an older hold cannot revoke a newer same-evidence allow (newer allow finished first)', async () => {
    const repo = getRepo();
    const base = await repo.advanceGeneration('seq-b1', 'd', 1);
    await repo.admitIfCurrent('seq-b1', 'd', base.assessmentSeq, 'a0', 2, 'ev');
    const olderHold = await repo.advanceGeneration('seq-b1', 'd', 3);
    const newerAllow = await repo.advanceGeneration('seq-b1', 'd', 4);
    expect(await repo.refreshEvidence('seq-b1', 'd', newerAllow.assessmentSeq, 'ev')).toBe(true);
    expect(await repo.revokeIfCurrent('seq-b1', 'd', olderHold.assessmentSeq, 5)).toBe(false);
    expect(await repo.isAdmitted('seq-b1', 'd')).toBe(true);
  });

  it('an older hold revokes first, then the newer same-evidence allow re-admits (older hold finished first)', async () => {
    const repo = getRepo();
    const base = await repo.advanceGeneration('seq-b2', 'd', 1);
    await repo.admitIfCurrent('seq-b2', 'd', base.assessmentSeq, 'a0', 2, 'ev');
    const olderHold = await repo.advanceGeneration('seq-b2', 'd', 3);
    const newerAllow = await repo.advanceGeneration('seq-b2', 'd', 4);
    expect(await repo.revokeIfCurrent('seq-b2', 'd', olderHold.assessmentSeq, 5)).toBe(true);
    expect(await repo.isAdmitted('seq-b2', 'd')).toBe(false);
    expect(await repo.refreshEvidence('seq-b2', 'd', newerAllow.assessmentSeq, 'ev')).toBe(false); // nothing left to refresh
    expect(await repo.admitIfCurrent('seq-b2', 'd', newerAllow.assessmentSeq, 'new-allow', 6, 'ev')).toBe(true);
    expect(await repo.isAdmitted('seq-b2', 'd')).toBe(true);
  });

  it('a successful reassessment of the same evidence blocks a delayed older hold (finding 2)', async () => {
    const repo = getRepo();
    const base = await repo.advanceGeneration('seq-c', 'd', 1);
    await repo.admitIfCurrent('seq-c', 'd', base.assessmentSeq, 'a0', 2, 'ev');
    const olderHold = await repo.advanceGeneration('seq-c', 'd', 3);
    const newerAllow = await repo.advanceGeneration('seq-c', 'd', 4);
    expect(await repo.refreshEvidence('seq-c', 'd', newerAllow.assessmentSeq, 'ev')).toBe(true); // all compare fields unchanged
    expect(await repo.revokeIfCurrent('seq-c', 'd', olderHold.assessmentSeq, 5)).toBe(false);
    expect(await repo.isAdmitted('seq-c', 'd')).toBe(true);
  });

  it('refuses stale or foreign-digest applications and records the applied sequence', async () => {
    const repo = getRepo();
    const g1 = await repo.advanceGeneration('seq-d', 'd1', 1);
    expect(await repo.admitIfCurrent('seq-d', 'd1', g1.assessmentSeq, 'a1', 2, 'src:1')).toBe(true);
    expect((await repo.getGeneration('seq-d'))).toMatchObject({ appliedSeq: g1.assessmentSeq, admittedEvidence: 'src:1' });
    expect(await repo.revokeIfCurrent('seq-d', 'other', g1.assessmentSeq + 1, 3)).toBe(false); // other digest
    const g2 = await repo.advanceGeneration('seq-d', 'd2', 4); // digest moved: generation bumped, admission void
    expect(await repo.isAdmitted('seq-d', 'd2')).toBe(false);
    expect(await repo.admitIfCurrent('seq-d', 'd1', g1.assessmentSeq, 'a1b', 5)).toBe(false); // stale digest
    expect(await repo.admitIfCurrent('seq-d', 'd2', g2.assessmentSeq, 'a2', 6)).toBe(true);
    expect(await repo.revokeIfCurrent('seq-d', 'd2', g2.assessmentSeq, 7)).toBe(true);
    expect(await repo.isAdmitted('seq-d', 'd2')).toBe(false);
  });

  it('revoking bumps the generation only when it clears an admission', async () => {
    const repo = getRepo();
    const g = await repo.advanceGeneration('seq-e', 'd', 1);
    await repo.revokeIfCurrent('seq-e', 'd', g.assessmentSeq, 2); // nothing admitted
    expect((await repo.getGeneration('seq-e'))?.generation).toBe(g.generation);
    const g2 = await repo.advanceGeneration('seq-e', 'd', 3);
    await repo.admitIfCurrent('seq-e', 'd', g2.assessmentSeq, 'a', 4);
    const g3 = await repo.advanceGeneration('seq-e', 'd', 5);
    await repo.revokeIfCurrent('seq-e', 'd', g3.assessmentSeq, 6);
    expect((await repo.getGeneration('seq-e'))?.generation).toBe(g.generation + 1);
  });
}
