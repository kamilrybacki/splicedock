// In-memory SkillReviewStore for tests that exercise the real registry.

import type {
  SkillReviewDecision,
  SkillReviewRecord,
  SkillReviewStatus,
  SkillReviewStore,
} from '../../../../src/services/skills/base.js';

interface Row extends SkillReviewRecord {
  path: string;
  digest: string;
}

export class MemoryReviewStore implements SkillReviewStore {
  readonly rows = new Map<string, Row>();
  private key = (p: string, d: string): string => `${p}\0${d}`;

  async get(p: string, d: string): Promise<SkillReviewRecord | null> {
    return this.rows.get(this.key(p, d)) ?? null;
  }

  async upsertPending(p: string, d: string, verdict: string, findingsJson: string, now: number): Promise<SkillReviewRecord> {
    const existing = this.rows.get(this.key(p, d));
    if (existing) return existing;
    const row: Row = { path: p, digest: d, verdict, findingsJson, status: 'pending', approvalId: null, createdAt: now };
    this.rows.set(this.key(p, d), row);
    return row;
  }

  async setApprovalId(p: string, d: string, approvalId: string | null): Promise<boolean> {
    const row = this.rows.get(this.key(p, d));
    if (!row) return false;
    row.approvalId = approvalId;
    return true;
  }

  async updateScan(p: string, d: string, verdict: string, findingsJson: string): Promise<boolean> {
    const row = this.rows.get(this.key(p, d));
    if (!row || row.status !== 'pending') return false;
    Object.assign(row, { verdict, findingsJson });
    return true;
  }

  async list(opts: { status?: SkillReviewStatus } = {}): Promise<readonly SkillReviewRecord[]> {
    const rows = [...this.rows.values()];
    return opts.status === undefined ? rows : rows.filter((row) => row.status === opts.status);
  }

  /** Test-only: stands in for the operator's decision. */
  decide(p: string, d: string, status: SkillReviewDecision): void {
    const row = this.rows.get(this.key(p, d));
    if (!row) throw new Error('no row to decide');
    row.status = status;
  }
}
