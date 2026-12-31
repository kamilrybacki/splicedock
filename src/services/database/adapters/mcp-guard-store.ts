// MCP Guard persistence (ADR 0017). Dialect-neutral SQL: admit, refresh and revoke are each a single
// UPDATE conditional on the per-subject assessment sequence (`applied_seq <= seq`; an admit additionally
// needs `assess_seq = seq`, i.e. to still be the latest-started assessment), which both SQLite and Postgres
// (read committed, row re-check) evaluate atomically; the assessment that started last wins.

import type {
  ApprovedVersion, AssessmentInsert, GenerationRow, McpGuardRepository, ReviewRow, ReviewStatus, SensitivityKey,
} from '../../../contracts/outbound/mcp-guard.js';
import type { SqlDb } from '../base.js';

interface GenRaw {
  subject_key: string; subject_digest: string; generation: number | string;
  admitted_generation: number | string | null; admitted_assessment_id: string | null; admitted_evidence?: string | null;
  assess_seq?: number | string | null; applied_seq?: number | string | null; updated_at: number | string;
}
interface ReviewRaw {
  subject_key: string; subject_digest: string; findings_digest: string; findings_json: string | null; status: string;
  decided_by: string | null; decided_at: number | string | null; created_at: number | string;
}

/** Without the manifest, which can be long and is only read to compare it with another. */
const REVIEW_COLUMNS = 'subject_key, subject_digest, findings_digest, findings_json, status, decided_by, decided_at, created_at';

const num = (v: number | string): number => Number(v);

/** Assessments older than this are deleted, a few with each new one, so no single write has to clear a long history. */
const ASSESSMENT_HISTORY_MS = 30 * 24 * 3_600_000;
const ASSESSMENT_TRIM_ROWS = 200;

function toGen(r: GenRaw): GenerationRow {
  return {
    subjectKey: r.subject_key,
    subjectDigest: r.subject_digest,
    generation: num(r.generation),
    admittedGeneration: r.admitted_generation === null ? null : num(r.admitted_generation),
    admittedAssessmentId: r.admitted_assessment_id,
    admittedEvidence: r.admitted_evidence ?? null,
    assessmentSeq: num(r.assess_seq ?? 0),
    appliedSeq: num(r.applied_seq ?? 0),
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
      .prepare(`SELECT ${REVIEW_COLUMNS} FROM mcp_reviews WHERE subject_key = ? AND subject_digest = ? AND findings_digest = ?`)
      .get(k, d, f)) as ReviewRaw | undefined;
    return r ? toReview(r) : null;
  };

  /**
   * Opens (or revives) the review for these findings and supersedes the subject's other pending reviews.
   * With `seq`, the sequence must still be the latest-started one for this digest, checked up front and
   * again in every statement, so a stale hold leaves the winning hold's review alone; null when it did
   * not apply.
   */
  const writeReview = (
    subjectKey: string, subjectDigest: string, findingsDigest: string, now: number,
    findingsJson: string | undefined, seq: number | undefined, manifestJson?: string,
  ): Promise<ReviewRow | null> =>
    db.transaction(async () => {
      const latest = seq === undefined
        ? ''
        : ' AND EXISTS (SELECT 1 FROM mcp_generations g WHERE g.subject_key = ? AND g.subject_digest = ? AND g.assess_seq = ?)';
      const gate = seq === undefined ? [] : [subjectKey, subjectDigest, seq];
      if (seq !== undefined) {
        const current = await db
          // Row-locked on Postgres (READ COMMITTED): concurrent review writers of one subject serialize, so an
          // older writer cannot commit a pending review after a newer one superseded it. sqlite serializes already.
          .prepare(`SELECT 1 AS ok FROM mcp_generations WHERE subject_key = ? AND subject_digest = ? AND assess_seq = ?${db.rowLock('update')}`)
          .get(subjectKey, subjectDigest, seq);
        if (!current) return null;
      }
      await db
        .prepare(
          `INSERT INTO mcp_reviews (subject_key, subject_digest, findings_digest, findings_json, manifest_json, status, created_at)
           SELECT ?, ?, ?, ?, ?, 'pending', ? WHERE 1 = 1${latest} ON CONFLICT DO NOTHING`,
        )
        .run(subjectKey, subjectDigest, findingsDigest, findingsJson ?? null, manifestJson ?? null, now, ...gate);
      // Findings that flip back to an earlier set revive that review instead of leaving it stuck. What it says is written
      // again, because another version may have been approved since.
      await db
        .prepare(
          `UPDATE mcp_reviews SET status = 'pending', findings_json = COALESCE(?, findings_json), manifest_json = ?
            WHERE subject_key = ? AND subject_digest = ? AND findings_digest = ? AND status = 'superseded'${latest}`,
        )
        .run(findingsJson ?? null, manifestJson ?? null, subjectKey, subjectDigest, findingsDigest, ...gate);
      // A review for different findings (or a moved subject) makes any other pending review for
      // this subject stale; the conditional decide update then refuses it.
      await db
        .prepare(
          `UPDATE mcp_reviews SET status = 'superseded', manifest_json = NULL
            WHERE subject_key = ? AND status = 'pending' AND NOT (subject_digest = ? AND findings_digest = ?)${latest}`,
        )
        .run(subjectKey, subjectDigest, findingsDigest, ...gate);
      const row = await getReview(subjectKey, subjectDigest, findingsDigest);
      // A newer assessment can start between the up-front check and the gated insert: a lost race, not an error.
      if (!row && seq !== undefined) return null;
      if (!row) throw new Error('mcp_reviews row missing after open');
      return row;
    })();

  return {
    getGeneration,
    getReview,

    async listReviews(status) {
      const rows = (await db
        .prepare(`SELECT ${REVIEW_COLUMNS} FROM mcp_reviews WHERE status = ? ORDER BY created_at ASC, subject_key ASC LIMIT 500`)
        .all(status)) as ReviewRaw[];
      return rows.map(toReview);
    },

    async revokeIfCurrent(subjectKey, subjectDigest, seq, now) {
      // The generation only moves when an admission is actually cleared. Column references on the right
      // of SET read the pre-update row in both dialects.
      const res = await db
        .prepare(
          `UPDATE mcp_generations
              SET generation = CASE WHEN admitted_generation = generation THEN generation + 1 ELSE generation END,
                  admitted_generation = NULL, admitted_assessment_id = NULL, admitted_evidence = NULL,
                  applied_seq = ?, updated_at = ?
            WHERE subject_key = ? AND subject_digest = ? AND applied_seq <= ?`,
        )
        .run(seq, now, subjectKey, subjectDigest, seq);
      return res.changes > 0;
    },

    async advanceGeneration(subjectKey, subjectDigest, now) {
      // Same digest again keeps the generation (no spurious revocation) but still takes a new sequence.
      // RETURNING hands back this statement's own row, so a concurrent advance cannot swap the sequence.
      const row = (await db
        .prepare(
          `INSERT INTO mcp_generations (subject_key, subject_digest, generation, assess_seq, applied_seq, updated_at)
           VALUES (?, ?, 1, 1, 0, ?)
           ON CONFLICT(subject_key) DO UPDATE SET
             generation = CASE WHEN mcp_generations.subject_digest = excluded.subject_digest
                               THEN mcp_generations.generation ELSE mcp_generations.generation + 1 END,
             assess_seq = mcp_generations.assess_seq + 1,
             subject_digest = excluded.subject_digest,
             updated_at = excluded.updated_at
           RETURNING *`,
        )
        .get(subjectKey, subjectDigest, now)) as GenRaw | undefined;
      if (!row) throw new Error(`mcp_generations row missing for ${subjectKey}`);
      return toGen(row);
    },

    async admitIfCurrent(subjectKey, subjectDigest, seq, assessmentId, now, evidence) {
      return db.transaction(async () => {
        const res = await db
          .prepare(
            `UPDATE mcp_generations
                SET admitted_generation = generation, admitted_assessment_id = ?, admitted_evidence = ?,
                    applied_seq = ?, updated_at = ?
              WHERE subject_key = ? AND subject_digest = ? AND applied_seq <= ? AND assess_seq = ?`,
          )
          .run(assessmentId, evidence ?? null, seq, now, subjectKey, subjectDigest, seq, seq);
        if (res.changes === 0) return false;
        await db
          .prepare(
            `INSERT INTO mcp_admissions (subject_key, subject_digest, generation, assessment_id, admitted_at)
             SELECT subject_key, subject_digest, generation, ?, ? FROM mcp_generations WHERE subject_key = ?`,
          )
          .run(assessmentId, now, subjectKey);
        return true;
      })();
    },

    async refreshEvidence(subjectKey, subjectDigest, seq, evidence) {
      const res = await db
        .prepare(
          `UPDATE mcp_generations SET admitted_evidence = ?, applied_seq = ?
            WHERE subject_key = ? AND subject_digest = ? AND admitted_generation = generation AND applied_seq <= ?`,
        )
        .run(evidence, seq, subjectKey, subjectDigest, seq);
      return res.changes > 0;
    },

    async isAdmitted(subjectKey, subjectDigest) {
      const g = await getGeneration(subjectKey);
      return g !== null && g.subjectDigest === subjectDigest && g.admittedGeneration === g.generation;
    },

    async listRecentAssessments(limit) {
      const rows = (await db
        .prepare('SELECT id, subject_key, subject_digest, generation, verdict, action, findings_json, created_at FROM mcp_assessments ORDER BY created_at DESC, id DESC LIMIT ?')
        .all(Math.max(1, Math.floor(limit)))) as Array<{ id: string; subject_key: string; subject_digest: string; generation: number | string; verdict: string; action: string; findings_json: string; created_at: number | string }>;
      return rows.map((r) => ({
        id: r.id, subjectKey: r.subject_key, subjectDigest: r.subject_digest, generation: num(r.generation),
        verdict: r.verdict, action: r.action, findingsJson: r.findings_json, createdAt: num(r.created_at),
      }));
    },

    async insertAssessment(a: AssessmentInsert) {
      await db
        .prepare(
          `INSERT INTO mcp_assessments (id, subject_key, subject_digest, generation, verdict, action, findings_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(a.id, a.subjectKey, a.subjectDigest, a.generation, a.verdict, a.action, a.findingsJson, a.createdAt);
      await db
        .prepare(
          `DELETE FROM mcp_assessments WHERE id IN (
             SELECT id FROM mcp_assessments WHERE created_at < ? ORDER BY created_at, id LIMIT ?${db.rowLock('skip_locked')})`,
        )
        .run(a.createdAt - ASSESSMENT_HISTORY_MS, ASSESSMENT_TRIM_ROWS)
        .catch(() => undefined); // the assessment counts; the next one clears what is left
    },

    openReview: async (subjectKey, subjectDigest, findingsDigest, now, findingsJson) => {
      const row = await writeReview(subjectKey, subjectDigest, findingsDigest, now, findingsJson, undefined);
      if (!row) throw new Error('mcp_reviews row missing after open');
      return row;
    },

    openReviewIfLatest: (subjectKey, subjectDigest, findingsDigest, now, findingsJson, seq, manifestJson) =>
      writeReview(subjectKey, subjectDigest, findingsDigest, now, findingsJson, seq, manifestJson),

    decideReview: (subjectKey, subjectDigest, findingsDigest, status, by, now) =>
      db.transaction(async () => {
        const res = await db
          .prepare(
            `UPDATE mcp_reviews SET status = ?, decided_by = ?, decided_at = ?
              WHERE subject_key = ? AND subject_digest = ? AND findings_digest = ? AND status = 'pending'
                AND EXISTS (SELECT 1 FROM mcp_generations g WHERE g.subject_key = ? AND g.subject_digest = ?)`,
          )
          .run(status, by, now, subjectKey, subjectDigest, findingsDigest, subjectKey, subjectDigest);
        if (res.changes !== 1) return false;
        // Two manifests of a subject are worth keeping: the one that was approved last, and one that waits for a decision.
        const needless = status === 'approved' ? "status <> 'pending' AND NOT (subject_digest = ? AND findings_digest = ?)" : 'subject_digest = ? AND findings_digest = ?';
        await db
          .prepare(`UPDATE mcp_reviews SET manifest_json = NULL WHERE subject_key = ? AND manifest_json IS NOT NULL AND ${needless}`)
          .run(subjectKey, subjectDigest, findingsDigest);
        return true;
      })(),

    async lastApproved(subjectKey): Promise<ApprovedVersion | null> {
      const r = (await db
        .prepare("SELECT decided_at, manifest_json FROM mcp_reviews WHERE subject_key = ? AND status = 'approved' ORDER BY decided_at DESC LIMIT 1")
        .get(subjectKey)) as { decided_at: number | string | null; manifest_json: string | null } | undefined;
      return r && r.decided_at !== null ? { decidedAt: num(r.decided_at), manifestJson: r.manifest_json } : null;
    },

    async keepApproved(subjectKey, subjectDigest, manifestJson) {
      await db
        .prepare(
          `UPDATE mcp_reviews SET manifest_json = ?
            WHERE subject_key = ? AND subject_digest = ? AND status = 'approved' AND manifest_json IS NULL
              AND decided_at = (SELECT MAX(r.decided_at) FROM mcp_reviews r WHERE r.subject_key = ? AND r.status = 'approved')`,
        )
        .run(manifestJson, subjectKey, subjectDigest, subjectKey);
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
