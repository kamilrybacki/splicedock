// Admission service (ADR 0017): one entry point deciding whether a remote
// mcp_proxy upstream's manifest may be exposed. Guard off => always admits and
// never touches storage, so behaviour is identical to the unguarded path.

import { logger } from '../../common/logger.js';
import { guardOn } from './guard-switch.js';
import type { McpGuardRepository } from '../../contracts/outbound/mcp-guard.js';
import type { Decision, Plan, ReviewInput } from '../../contracts/internal/mcp-guard/pipeline.js';
import type { JsonValue, ManifestProjection, SubjectSections } from '../../contracts/internal/mcp-guard/subject.js';
import { canonicalize } from './canonical.js';
import { compareManifests, shownChanges, type Changes, type Comparison, type NewText } from './changes.js';
import { manifestDigest, subjectDigest } from './digest.js';
import { assessManifest, resolveAdmissionPlan, type ManifestJudge } from './assessment.js';
import { reduceDecision } from './decision.js';
import { firstNew, type ReadFirst } from './read-first.js';
import type { SeenServer } from './server-tools.js';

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
  /** Set when audit-only mode admitted a subject that enforcing mode would have held or denied. */
  readonly auditOverride?: { readonly wouldHave: 'hold' | 'deny'; readonly reasons: readonly string[] };
}

export interface AdmissionDeps {
  readonly repo: McpGuardRepository;
  /** A function lets a runtime switch flip the guard; a throwing read counts as enabled (fail closed). */
  readonly enabled: boolean | (() => Promise<boolean>);
  readonly plan: Plan | (() => Promise<Plan>);
  readonly fallbackPlan?: Plan;
  readonly judge?: ManifestJudge;
  /**
   * Runtime switch. false = audit-only: an automatic hold or deny is recorded as a warning and the
   * subject is admitted anyway. An operator's rejection is still honoured; a throwing read enforces.
   */
  readonly blocking?: () => Promise<boolean>;
  /** Called (identifiers and reason codes only) when audit-only mode admitted something enforcement would have stopped. */
  readonly onAudit?: (event: { readonly subjectKey: string; readonly wouldHave: 'hold' | 'deny'; readonly reasons: readonly string[] }) => void;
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
  /**
   * Picks what a reviewer should read first, and only from `added` if there is a version to compare with. It is only asked when a
   * review opens, and can't change the decision.
   */
  readonly readFirst?: (manifest: ManifestProjection, added?: NewText) => Promise<readonly ReadFirst[]>;
  /**
   * Gets every manifest, to find out which of its tools change something (ADR 0024). Returns whether it is the first one of this
   * server. It can't change the decision.
   */
  readonly observe?: (server: SeenServer) => Promise<boolean>;
  /** Pause between two looks at the verdict of a newer assessment; a timer by default. */
  readonly pause?: (ms: number) => Promise<void>;
}

/** A longer manifest isn't kept for the comparison with the next one. A server with a hundred tools has about 0.1 MB. */
const LONGEST_KEPT = 2_000_000;

/** Longest a lost allow waits for the newer assessment, which can ask a model first: 19 s together. */
const VERDICT_PAUSES_MS = [25, 50, 100, 200, 400, 800, 1_600, 3_200, 6_400, 6_400];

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

async function evidenceScope(deps: AdmissionDeps): Promise<{
  readonly evidence: string | null;
  readonly extraFacts: AdmissionDeps['extraFacts'];
}> {
  if (deps.capture) {
    try { return await deps.capture(); } catch { return { evidence: null, extraFacts: undefined }; }
  }
  let evidence: string | null;
  try { evidence = (await deps.evidence?.()) ?? null; } catch { evidence = null; }
  return { evidence, extraFacts: deps.extraFacts };
}

type Assessment = Awaited<ReturnType<typeof assessManifest>>;
type Generation = Awaited<ReturnType<McpGuardRepository['advanceGeneration']>>;

async function reviewInput(
  repo: McpGuardRepository, key: string, digest: string, findingsDigest: string, wasAdmitted: boolean,
): Promise<ReviewInput> {
  const review = await repo.getReview(key, digest, findingsDigest);
  const live = review && review.status !== 'superseded' ? review : null;
  return {
    state: live && (live.status === 'approved' || live.status === 'rejected') ? live.status : 'none',
    matches: live !== null,
    candidateNew: !wasAdmitted,
  };
}

async function applyAssessment(deps: AdmissionDeps, result: {
  readonly key: string;
  readonly digest: string;
  readonly gen: Generation;
  readonly assessment: Assessment;
  readonly decision: Decision;
  readonly now: number;
  readonly wasAdmitted: boolean;
  readonly evidence: string | null;
  /** Audit-only: keep a pending review open (hold or deny) for a subject that was admitted anyway, so the operator is warned in Approvals. */
  readonly openReview?: boolean;
  readonly manifest: ManifestProjection;
}): Promise<boolean> {
  const { repo } = deps;
  const { key, digest, gen, assessment, decision, now, wasAdmitted, evidence, openReview, manifest } = result;
  const seq = gen.assessmentSeq;
  // Revoke first so a failed audit write cannot leave a previous admission standing.
  if (decision.action !== 'admit') await repo.revokeIfCurrent(key, digest, seq, now);
  const findings = { ...assessment.findings, reasons: decision.reasons };
  await repo.insertAssessment({
    id: deps.newId(), subjectKey: key, subjectDigest: digest, generation: gen.generation,
    verdict: decision.verdict, action: decision.action,
    findingsJson: canonicalize({
      ...findings, policyRevision: assessment.policyRevision, judgeStatus: assessment.judgeStatus,
      ...(assessment.flags?.length ? { judgeFlags: assessment.flags } : {}),
    }),
    createdAt: now,
  });

  // All writes bind this assessment's start sequence, including the review proposal.
  const openIfLatest = async (): Promise<void> => {
    const open = (more: Hints, kept?: string): Promise<unknown> =>
      repo.openReviewIfLatest(key, digest, assessment.findingsDigest, now, canonicalize({ ...findings, ...more }), seq, kept);
    // Not part of the digest: the same findings stay the same review, whatever a later version picks. A review that is there
    // keeps its text, so nothing is read again each time the server is looked at.
    const there = await repo.getReview(key, digest, assessment.findingsDigest);
    if (there !== null && there.status !== 'superseded') { await open({}); return; }
    const kept = canonicalize(manifest);
    await open(await hintsFor(deps, key, manifest), kept.length <= LONGEST_KEPT ? kept : undefined);
  };
  if (decision.action === 'admit') {
    if (openReview) await openIfLatest();
    if (wasAdmitted && await repo.refreshEvidence(key, digest, seq, evidence)) return true;
    if (await repo.admitIfCurrent(key, digest, seq, deps.newId(), now, evidence)) return true;
    return verdictOfNewer(deps, key, digest);
  }
  if (decision.action === 'hold') await openIfLatest();
  return false;
}

/**
 * After an allow that could not apply because a newer assessment started, often on another replica:
 * that one decides. Reporting an admitted subject as unadmitted would drop its tools from the caller
 * until the next refresh, so a subject that is not admitted yet waits for the verdict.
 * The call guard checks the evidence revision separately at dispatch.
 */
async function verdictOfNewer(deps: AdmissionDeps, key: string, digest: string): Promise<boolean> {
  const pause = deps.pause ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  for (let look = 0; ; look++) {
    const row = await deps.repo.getGeneration(key);
    if (row === null || row.subjectDigest !== digest) return false;
    if (row.admittedGeneration === row.generation) return true;
    const ms = VERDICT_PAUSES_MS[look];
    if (row.appliedSeq >= row.assessmentSeq || ms === undefined) return false;
    await pause(ms);
  }
}

/** What a review shows besides its findings. */
interface Hints {
  readonly readFirst?: readonly ReadFirst[];
  readonly changes?: Changes;
}

/** This version, compared with the one that was approved last. */
async function sinceApproval(deps: AdmissionDeps, key: string, manifest: ManifestProjection): Promise<Comparison & { readonly since: number } | undefined> {
  try {
    const approved = await deps.repo.lastApproved(key);
    return approved?.manifestJson ? { since: approved.decidedAt, ...compareManifests(JSON.parse(approved.manifestJson) as ManifestProjection, manifest) } : undefined;
  } catch {
    return undefined;
  }
}

/** Without any of this, the review opens all the same. New text is shown even if nothing can say how suspicious it is. */
async function hintsFor(deps: AdmissionDeps, key: string, manifest: ManifestProjection): Promise<Hints> {
  const compared = await sinceApproval(deps, key, manifest);
  let picked: readonly ReadFirst[] | undefined;
  try {
    picked = compared?.text.size === 0 ? [] : await deps.readFirst?.(manifest, compared?.text);
  } catch { /* as if there were no reader */ }
  const readFirst = picked ?? (compared ? firstNew(manifest, compared.text) : []);
  return {
    ...(readFirst.length > 0 ? { readFirst } : {}),
    ...(compared ? { changes: shownChanges(compared.since, compared, picked ?? null) } : {}),
  };
}

/** A server that was approved before this was asked has no list of tools yet, and its manifest may not have been kept either. */
async function observed(deps: AdmissionDeps, { subjectKey, sections, manifest }: AdmissionInput, digest: string): Promise<void> {
  try {
    const isFirst = await deps.observe?.({ subjectKey, subjectDigest: digest, address: canonicalize(sections.identity), manifest });
    const kept = isFirst ? canonicalize(manifest) : '';
    if (kept !== '' && kept.length <= LONGEST_KEPT) await deps.repo.keepApproved(subjectKey, digest, kept);
  } catch (error) {
    // Without a list, every tool counts as one that changes something.
    logger.warn('mcp guard could not keep the tools of a server', { subject: subjectKey, error: error instanceof Error ? error.message : 'unknown' });
  }
}

async function isBlocking(deps: AdmissionDeps): Promise<boolean> {
  if (!deps.blocking) return true;
  try { return await deps.blocking(); } catch { return true; }
}

/** Audit-only: turns an automatic hold/deny into an admit that still carries the original warning. */
function auditDecision(decision: Decision): Decision {
  return {
    ...decision, action: 'admit', quarantine: false,
    reasons: [...decision.reasons, `audit-only:would-${decision.action}`],
    trace: [...decision.trace, 'audit-only'],
  };
}

export function createAdmissionService(deps: AdmissionDeps): AdmissionService {
  const { repo } = deps;
  return {
    async admit(input) {
      if (!(await guardOn(deps.enabled))) return { admitted: true };
      const now = deps.now();
      const key = input.subjectKey;
      const subject: SubjectSections = {
        ...input.sections,
        capabilities: { declared: input.sections.capabilities, manifest: manifestDigest(input.manifest) },
      };
      const digest = subjectDigest(subject);
      const gen = await repo.advanceGeneration(key, digest, now);
      const wasAdmitted = gen.admittedGeneration !== null && (await repo.isAdmitted(key, digest));
      await observed(deps, input, digest);

      // Capture the evidence revision before its facts so the admission binds evaluated evidence.
      const { evidence, extraFacts } = await evidenceScope(deps);
      const plan = await resolveAdmissionPlan(deps.plan, deps.fallbackPlan);
      const assessment = await assessManifest({
        plan, manifest: input.manifest, subjectDigest: digest,
        facts: await mergeFacts(input.facts, extraFacts), judge: deps.judge,
      });
      const { constraints, summary, findingsDigest } = assessment;
      const review = await reviewInput(repo, key, digest, findingsDigest, wasAdmitted);
      const enforced = reduceDecision(constraints, review, summary);
      const audit = enforced.action !== 'admit' && !enforced.trace.includes('review-rejected') && !(await isBlocking(deps));
      const decision = audit ? auditDecision(enforced) : enforced;
      const admitted = await applyAssessment(deps, {
        key, digest, gen, assessment, decision, now, wasAdmitted, evidence, openReview: audit, manifest: input.manifest,
      });
      const auditOverride = audit ? { wouldHave: enforced.action as 'hold' | 'deny', reasons: enforced.reasons } : undefined;
      if (auditOverride) {
        try { deps.onAudit?.({ subjectKey: key, ...auditOverride }); } catch { /* logging must never change the verdict */ }
      }
      return { admitted, decision, subjectDigest: digest, findingsDigest, generation: gen.generation, ...(auditOverride ? { auditOverride } : {}) };
    },
  };
}
