// Admission service (ADR 0017): one entry point deciding whether a remote
// mcp_proxy upstream's manifest may be exposed. Guard off => always admits and
// never touches storage, so behaviour is identical to the unguarded path.

import { guardOn } from './guard-switch.js';
import type { McpGuardRepository } from '../../contracts/outbound/mcp-guard.js';
import type { Decision, Plan, ReviewInput } from '../../contracts/internal/mcp-guard/pipeline.js';
import type { JsonValue, ManifestProjection, SubjectSections } from '../../contracts/internal/mcp-guard/subject.js';
import { canonicalize } from './canonical.js';
import { manifestDigest, sha256Hex, subjectDigest } from './digest.js';
import { evaluateChecks } from './checks.js';
import { summarize } from './summarize.js';
import { planJudge } from './judge-plan.js';
import { evaluateGates } from './gates.js';
import { reduceDecision } from './decision.js';

export interface AdmissionInput {
  readonly subjectKey: string;
  readonly manifest: ManifestProjection;
  readonly sections: SubjectSections;
  readonly facts: Readonly<Record<string, JsonValue>>;
}

export interface AdmissionOutcome {
  readonly admitted: boolean;
  readonly decision?: Decision;
  readonly subjectDigest?: string;
  readonly findingsDigest?: string;
  readonly generation?: number;
}

export interface AdmissionDeps {
  readonly repo: McpGuardRepository;
  /** A function lets a runtime switch flip the guard; a throwing read counts as enabled (fail closed). */
  readonly enabled: boolean | (() => Promise<boolean>);
  readonly plan: Plan;
  readonly now: () => number;
  readonly newId: () => string;
  /** Extra facts merged under the caller's (e.g. Dockwatch snapshot currency). */
  /** Opaque token of the evidence revision this admission relies on; stored with the admission. */
  readonly evidence?: () => Promise<string | null>;
  /** Receives the caller's facts (incl. `subject`) so supplier facts can be subject-aware. */
  /**
   * Preferred over `evidence` + `extraFacts`: ONE scope (sources, snapshot revisions) read once, so the
   * verdict and the bound token can never describe different source sets or revisions.
   */
  readonly capture?: () => Promise<{
    readonly evidence: string | null;
    readonly extraFacts: NonNullable<AdmissionDeps['extraFacts']>;
  }>;
  readonly extraFacts?: (facts: Readonly<Record<string, JsonValue>>) => Promise<Readonly<Record<string, JsonValue>>>;
}

export interface AdmissionService {
  admit(input: AdmissionInput): Promise<AdmissionOutcome>;
}

/** A throwing supplier adds no facts, so any check that needs them reports failed coverage. */
async function mergeFacts(
  facts: Readonly<Record<string, JsonValue>>,
  extra: AdmissionDeps['extraFacts'],
): Promise<Readonly<Record<string, JsonValue>>> {
  if (!extra) return facts;
  try { return { ...facts, ...(await extra(facts)) }; } catch { return facts; }
}

export function createAdmissionService(deps: AdmissionDeps): AdmissionService {
  const { repo, plan } = deps;
  // A failing supplier records no revision, which the call guard treats as stale.
  const currentEvidence = async (): Promise<string | null> => {
    try { return (await deps.evidence?.()) ?? null; } catch { return null; }
  };
  // A failing capture records no revision (stale at the call guard) and adds no facts (failed coverage).
  const scope = async (): Promise<{ evidence: string | null; extraFacts: AdmissionDeps['extraFacts'] }> => {
    if (!deps.capture) return { evidence: await currentEvidence(), extraFacts: deps.extraFacts };
    try { return await deps.capture(); } catch { return { evidence: null, extraFacts: undefined }; }
  };
  return {
    async admit(input) {
      if (!(await guardOn(deps.enabled))) return { admitted: true };
      const now = deps.now();
      const subject: SubjectSections = {
        ...input.sections,
        capabilities: { declared: input.sections.capabilities, manifest: manifestDigest(input.manifest) },
      };
      const digest = subjectDigest(subject);
      const gen = await repo.advanceGeneration(input.subjectKey, digest, now);
      const wasAdmitted = gen.admittedGeneration !== null && (await repo.isAdmitted(input.subjectKey, digest));

      // Read the revision BEFORE the facts: the verdict then reflects this revision or a newer one,
      // and the admission is bound to this (never a newer, unevaluated) one. A snapshot published
      // meanwhile mismatches at the call guard, which forces a re-assessment.
      const { evidence, extraFacts } = await scope();
      const run = evaluateChecks(plan, await mergeFacts(input.facts, extraFacts));
      const summary = summarize(run.signals, plan.policy);
      const judgePlan = planJudge(summary, plan.policy);
      const judge = { status: judgePlan.request ? 'skipped' : 'disabled' } as const;
      const constraints = evaluateGates(plan, { summary, coverage: run.coverage, judge });
      const findingsDigest = sha256Hex(canonicalize({ signals: run.signals as unknown as JsonValue, coverage: run.coverage }));

      const review = await repo.getReview(input.subjectKey, digest, findingsDigest);
      // A superseded review no longer speaks for these findings; it counts as absent.
      const live = review && review.status !== 'superseded' ? review : null;
      const reviewInput: ReviewInput = {
        state: live && (live.status === 'approved' || live.status === 'rejected') ? live.status : 'none',
        matches: live !== null,
        // Every not-yet-admitted candidate (first registration or changed subject) needs review.
        candidateNew: !wasAdmitted,
      };
      // A subject already admitted at this digest only needs the deterministic gates re-run.
      const decision = reduceDecision(constraints, wasAdmitted ? { ...reviewInput, candidateNew: false } : reviewInput, summary);

      // A hold or deny is recorded BEFORE the audit row: an audit-write failure must not discard the
      // decision and leave a previous admission standing.
      if (decision.action !== 'admit') await repo.revokeIfCurrent(input.subjectKey, digest, gen.assessmentSeq, now);
      await repo.insertAssessment({
        id: deps.newId(), subjectKey: input.subjectKey, subjectDigest: digest, generation: gen.generation,
        verdict: decision.verdict, action: decision.action,
        findingsJson: canonicalize({ signals: run.signals as unknown as JsonValue, coverage: run.coverage, reasons: decision.reasons }),
        createdAt: now,
      });

      // Every outcome is applied under this assessment's start-time sequence, so the assessment that
      // started last wins whatever order the results arrive in. An allow admits only while it is still the
      // latest-started assessment (otherwise the newer one decides, which also covers a digest that went
      // A -> B -> A); a hold or deny is recorded even when nothing is admitted yet, which is what stops an
      // older allow that is still running from admitting after it.
      const seq = gen.assessmentSeq;
      let admitted = false;
      if (decision.action === 'admit') {
        // An already-admitted subject only re-binds its evidence; if a revocation by an older assessment
        // landed meanwhile, this newer allow admits afresh.
        admitted = (wasAdmitted && (await repo.refreshEvidence(input.subjectKey, digest, seq, evidence))) ||
          (await repo.admitIfCurrent(input.subjectKey, digest, seq, deps.newId(), now, evidence));
      } else {
        // Record the hold FIRST: if opening the review fails, the subject is still held and the error
        // propagates afterwards. A stale hold opens no review (it must not supersede the winner's).
        if (decision.action === 'hold') {
          await repo.openReviewIfLatest(input.subjectKey, digest, findingsDigest, now, canonicalize({ signals: run.signals as unknown as JsonValue, coverage: run.coverage, reasons: decision.reasons }), seq);
        }
      }
      return { admitted, decision, subjectDigest: digest, findingsDigest, generation: gen.generation };
    },
  };
}
