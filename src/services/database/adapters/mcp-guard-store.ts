// MCP Guard persistence (ADR 0017). Dialect-neutral SQL: the admission
// compare-and-set is a single conditional UPDATE, which both SQLite and
// Postgres (read committed, row re-check) evaluate atomically.

import type {
  AssessmentInsert, GenerationRow, McpGuardRepository, ReviewRow, ReviewStatus, SensitivityKey,
} from '../../../contracts/outbound/mcp-guard.js';
import type { SqlDb } from '../base.js';

interface GenRaw {
  subject_key: string; subject_digest: string; generation: number | string;
  admitted_generation: number | string | null; admitted_assessment_id: string | null; admitted_evidence?: string | null; updated_at: number | string;
}
interface ReviewRaw {
  subject_key: string; subject_digest: string; findings_digest: string; findings_json: string | null; status: string;
  decided_by: string | null; decided_at: number | string | null; created_at: number | string;
}

const num = (v: number | string): number => Number(v);

function toGen(r: GenRaw): GenerationRow {
  return {
    subjectKey: r.subject_key,
    subjectDigest: r.subject_digest,
    generation: num(r.generation),
    admittedGeneration: r.admitted_generation === null ? null : num(r.admitted_generation),
    admittedAssessmentId: r.admitted_assessment_id,
    admittedEvidence: r.admitted_evidence ?? null,
    updatedAt: num(r.updated_at),
  };
}

function toReview(r: ReviewRaw): ReviewRow {
  return {
    subjectKey: r.subject_key,
    subjectDigest: r.subject_digest,
    findingsDigest: r.findings_digest,
    findingsJson: r.findings_json ?? null,
    status: r.status as ReviewStatus,
    decidedBy: r.decided_by,
    decidedAt: r.decided_at === null ? null : num(r.decided_at),
    createdAt: num(r.created_at),
  };
}

export function createMcpGuardStore(db: SqlDb): McpGuardRepository {
  const getGeneration = async (subjectKey: string): Promise<GenerationRow | null> => {
    const r = (await db.prepare('SELECT * FROM mcp_generations WHERE subject_key = ?').get(subjectKey)) as GenRaw | undefined;
    return r ? toGen(r) : null;
  };
  const getReview = async (k: string, d: string, f: string): Promise<ReviewRow | null> => {
    const r = (await db
      .prepare('SELECT * FROM mcp_reviews WHERE subject_key = ? AND subject_digest = ? AND findings_digest = ?')
      .get(k, d, f)) as ReviewRaw | undefined;
    return r ? toReview(r) : null;
  };

  return {
    getGeneration,
    getReview,

    async listReviews(status) {
      const rows = (await db
        .prepare('SELECT * FROM mcp_reviews WHERE status = ? ORDER BY created_at ASC, subject_key ASC LIMIT 500')
        .all(status)) as ReviewRaw[];
      return rows.map(toReview);
    },

    async revokeIfCurrent(subjectKey, subjectDigest, generation, admittedEvidence, now) {
      // Null-safe evidence match without a nullable bind parameter (portable across dialects).
      const evidenceMatch = admittedEvidence === null ? 'admitted_evidence IS NULL' : 'admitted_evidence = ?';
      const args: Array<string | number> = [now, subjectKey, subjectDigest, generation];
      if (admittedEvidence !== null) args.push(admittedEvidence);
      const res = await db
        .prepare(
          `UPDATE mcp_generations SET generation = generation + 1, admitted_generation = NULL,
             admitted_assessment_id = NULL, admitted_evidence = NULL, updated_at = ?
           WHERE subject_key = ? AND subject_digest = ? AND generation = ?
             AND admitted_generation = generation AND ${evidenceMatch}`,
        )
        .run(...args);
      return res.changes > 0;
    },

    async advanceGeneration(subjectKey, subjectDigest, now) {
      // Same digest again is a no-op (no spurious revocation); a new digest bumps.
      await db
        .prepare(
          `INSERT INTO mcp_generations (subject_key, subject_digest, generation, updated_at)
           VALUES (?, ?, 1, ?)
           ON CONFLICT(subject_key) DO UPDATE SET
             generation = CASE WHEN mcp_generations.subject_digest = excluded.subject_digest
                               THEN mcp_generations.generation ELSE mcp_generations.generation + 1 END,
             subject_digest = excluded.subject_digest,
             updated_at = excluded.updated_at`,
        )
        .run(subjectKey, subjectDigest, now);
      const row = await getGeneration(subjectKey);
      if (!row) throw new Error(`mcp_generations row missing for ${subjectKey}`);
      return row;
    },

    async admitIfCurrent(subjectKey, subjectDigest, generation, assessmentId, now, evidence) {
      return db.transaction(async () => {
        const res = await db
          .prepare(
            `UPDATE mcp_generations
                SET admitted_generation = generation, admitted_assessment_id = ?, admitted_evidence = ?, updated_at = ?
              WHERE subject_key = ? AND generation = ? AND subject_digest = ?`,
          )
          .run(assessmentId, evidence ?? null, now, subjectKey, generation, subjectDigest);
        if (res.changes === 0) return false;
        await db
          .prepare(
            `INSERT INTO mcp_admissions (subject_key, subject_digest, generation, assessment_id, admitted_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(subjectKey, subjectDigest, generation, assessmentId, now);
        return true;
      })();
    },

    async refreshEvidence(subjectKey, subjectDigest, generation, evidence) {
      const res = await db
        .prepare(
          `UPDATE mcp_generations SET admitted_evidence = ?
            WHERE subject_key = ? AND generation = ? AND subject_digest = ? AND admitted_generation = generation`,
        )
        .run(evidence, subjectKey, generation, subjectDigest);
      return res.changes > 0;
    },

    async isAdmitted(subjectKey, subjectDigest) {
      const g = await getGeneration(subjectKey);
      return g !== null && g.subjectDigest === subjectDigest && g.admittedGeneration === g.generation;
    },

    async insertAssessment(a: AssessmentInsert) {
      await db
        .prepare(
          `INSERT INTO mcp_assessments (id, subject_key, subject_digest, generation, verdict, action, findings_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(a.id, a.subjectKey, a.subjectDigest, a.generation, a.verdict, a.action, a.findingsJson, a.createdAt);
    },

    async openReview(subjectKey, subjectDigest, findingsDigest, now, findingsJson) {
      await db
        .prepare(
          `INSERT INTO mcp_reviews (subject_key, subject_digest, findings_digest, findings_json, status, created_at)
           VALUES (?, ?, ?, ?, 'pending', ?) ON CONFLICT DO NOTHING`,
        )
        .run(subjectKey, subjectDigest, findingsDigest, findingsJson ?? null, now);
      // Findings that flip back to an earlier set revive that review instead of leaving it stuck.
      await db
        .prepare(
          `UPDATE mcp_reviews SET status = 'pending'
            WHERE subject_key = ? AND subject_digest = ? AND findings_digest = ? AND status = 'superseded'`,
        )
        .run(subjectKey, subjectDigest, findingsDigest);
      // A review for different findings (or a moved subject) makes any other pending review for
      // this subject stale; the conditional decide update then refuses it.
      await db
        .prepare(
          `UPDATE mcp_reviews SET status = 'superseded'
            WHERE subject_key = ? AND status = 'pending' AND NOT (subject_digest = ? AND findings_digest = ?)`,
        )
        .run(subjectKey, subjectDigest, findingsDigest);
      const row = await getReview(subjectKey, subjectDigest, findingsDigest);
      if (!row) throw new Error('mcp_reviews row missing after open');
      return row;
    },

    async decideReview(subjectKey, subjectDigest, findingsDigest, status, by, now) {
      const res = await db
        .prepare(
          `UPDATE mcp_reviews SET status = ?, decided_by = ?, decided_at = ?
            WHERE subject_key = ? AND subject_digest = ? AND findings_digest = ? AND status = 'pending'
              AND EXISTS (SELECT 1 FROM mcp_generations g WHERE g.subject_key = ? AND g.subject_digest = ?)`,
        )
        .run(status, by, now, subjectKey, subjectDigest, findingsDigest, subjectKey, subjectDigest);
      return res.changes === 1;
    },

    async markSensitive(k: SensitivityKey, expiresAt) {
      await db
        .prepare(
          `INSERT INTO mcp_sensitivity (profile, agent, token_id, expires_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(profile, agent, token_id) DO UPDATE SET expires_at = CASE WHEN excluded.expires_at > mcp_sensitivity.expires_at
                              THEN excluded.expires_at ELSE mcp_sensitivity.expires_at END`,
        )
        .run(k.profile, k.agent, k.tokenId, expiresAt);
    },

    async isSensitive(k: SensitivityKey, now) {
      const r = await db
        .prepare('SELECT expires_at FROM mcp_sensitivity WHERE profile = ? AND agent = ? AND token_id = ?')
        .get(k.profile, k.agent, k.tokenId);
      return r !== undefined && r !== null && num((r as { expires_at: number | string }).expires_at) > now;
    },
  };
}
