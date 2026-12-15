// ADR 0015 slice 2: the skill__learn use case.
//
// The agent supplies content only. The server composes the bundle, screens it,
// and writes it as a draft into the learn root. It never decides whether the
// draft is served: the registry derives origin from the real root directory and
// holds every learn-root skill as pending_review until an operator approves the
// exact content digest. Each call is one audit event; skill content and matched
// secret text never reach a result or the audit sink.

import { createHash } from 'node:crypto';
import { composeLearnBundle, type LearnDraft } from './learn-bundle.js';
import { createCallLimiter, createDraftLedger } from './learn-quota.js';
import { scanLearnSecrets } from './learn-secrets.js';
import type { SkillReviewStore } from './review.js';
import { aggregateDigest, scanSkill, type Finding, type Verdict } from './scan/index.js';
import { defaultRulesSource, type ScanRulesSource } from './scan-policy/provider.js';
import type { SkillRejection } from './types.js';
import { SkillUploadError, type BundleFile, type SkillBundleWriter, type UploadRegistryPort } from './upload.js';

export const LEARN_TOOL_NAME = 'skill__learn';
const DEFAULT_MAX_OPEN_DRAFTS = 50;
const DEFAULT_MAX_CALLS_PER_HOUR = 30;
const HOUR_MS = 60 * 60 * 1000;
const MAX_AUDIT_NAME_LENGTH = 64;

export interface LearnCaller {
  profile: string;
  tokenId: string;
}

export type LearnQuota = 'ok' | 'rate_limited' | 'drafts_full';

export type LearnFailureCode =
  | 'invalid_input'
  | 'secret_rejected'
  | 'dangerous'
  | 'rejected_digest'
  | 'already_reviewed'
  | 'exists'
  | 'quota_exceeded'
  | 'unavailable'
  | 'write_failed';

export interface LearnFindingRef {
  ruleId: string;
  file: string;
  line: number;
}

export interface LearnFailure {
  ok: false;
  code: LearnFailureCode;
  message: string;
  quota?: LearnQuota;
  digest?: string;
  verdict?: Verdict;
  findings?: readonly LearnFindingRef[];
}

export interface LearnSuccess {
  ok: true;
  name: string;
  digest: string;
  verdict: Verdict;
  state: 'pending_review';
  /** requested: a pending review row exists; already_pending: same bytes were already waiting. */
  review: 'requested' | 'already_pending' | 'not_confirmed';
  /** Soft-finding rule ids the reviewer will see. */
  flags: readonly string[];
  refreshFailed?: true;
}

export type LearnResult = LearnSuccess | LearnFailure;

export interface LearnAuditEvent {
  profile: string;
  tokenId: string;
  tool: typeof LEARN_TOOL_NAME;
  skill: string;
  digest?: string;
  verdict?: Verdict;
  quota: LearnQuota;
  outcome: 'created' | 'already_pending' | LearnFailureCode;
}

export interface LearnRegistryPort extends UploadRegistryPort {
  catalog(): readonly { path: string; digest: string }[];
}

export interface SkillLearnerDeps {
  writer: SkillBundleWriter;
  registry: LearnRegistryPort;
  reviews: SkillReviewStore;
  /** Directory names currently in the learn root. */
  listDrafts: () => Promise<readonly string[]>;
  audit: (event: LearnAuditEvent) => void;
  now?: () => number;
  maxOpenDrafts?: number;
  maxCallsPerHour?: number;
  /** Effective scan rules (shipped plus operator policy); defaults to the shipped rules. */
  rules?: ScanRulesSource;
}

export interface SkillLearner {
  learn(caller: LearnCaller, draft: LearnDraft): Promise<LearnResult>;
  /**
   * Records a call the tool boundary refused as malformed. It is charged to the
   * caller's call limit and audited like any other call, so malformed input
   * cannot be sent for free or off the audit trail. `name` is whatever the
   * caller sent as the name (any type); it is truncated and never trusted.
   */
  refuse(caller: LearnCaller, name: unknown, message: string): LearnFailure;
}

interface Prepared {
  name: string;
  files: BundleFile[];
  digest: string;
  verdict: Verdict;
  findings: readonly Finding[];
  soft: readonly Finding[];
}

interface RegistryState {
  taken: ReadonlySet<string>;
  drafts: readonly string[];
  pending: readonly string[];
}

const fold = (value: string): string => value.normalize('NFC').toLowerCase();
const sha256 = (bytes: Uint8Array): string => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

function fail(code: LearnFailureCode, message: string, extra: Partial<LearnFailure> = {}): LearnFailure {
  return { ok: false, code, message, ...extra };
}

const refs = (findings: readonly { ruleId: string; file: string; line: number }[]): LearnFindingRef[] =>
  findings.map(({ ruleId, file, line }) => ({ ruleId, file, line }));

async function prepare(draft: LearnDraft, rules: ScanRulesSource): Promise<Prepared | LearnFailure> {
  const bundle = composeLearnBundle(draft);
  if (!bundle.ok) return fail('invalid_input', bundle.message);
  const secrets = scanLearnSecrets(bundle.files);
  if (secrets.hard.length > 0) {
    return fail(
      'secret_rejected',
      'the draft contains a credential-shaped value; remove it and submit again (matched text is never echoed)',
      { findings: refs(secrets.hard) },
    );
  }
  const digest = aggregateDigest(bundle.files.map((file) => ({ path: file.path, digest: sha256(file.bytes) })));
  const scan = scanSkill(bundle.files, await rules(), {
    frontmatter: { name: draft.name, description: draft.description.trim() },
  });
  if (scan.verdict === 'dangerous') {
    return fail('dangerous', 'the draft was refused by the content scanner', {
      digest,
      verdict: scan.verdict,
      findings: refs(scan.findings),
    });
  }
  return {
    name: draft.name,
    files: bundle.files,
    digest,
    verdict: secrets.soft.length > 0 ? 'suspicious' : scan.verdict,
    findings: scan.findings,
    soft: secrets.soft,
  };
}

async function readState(deps: SkillLearnerDeps): Promise<RegistryState | LearnFailure> {
  try {
    const rejections: readonly SkillRejection[] = deps.registry.rejections;
    const drafts = await deps.listDrafts();
    const taken = new Set([
      ...deps.registry.catalog().map((entry) => fold(entry.path)),
      ...rejections.map((entry) => fold(entry.path)),
      ...drafts.map(fold),
    ]);
    const pending = rejections.filter((entry) => entry.reason === 'pending_review').map((entry) => entry.path);
    return { taken, drafts, pending };
  } catch {
    return fail('unavailable', 'skill state could not be read; try again later');
  }
}

export function createSkillLearner(deps: SkillLearnerDeps): SkillLearner {
  const now = deps.now ?? Date.now;
  const limiter = createCallLimiter({ max: deps.maxCallsPerHour ?? DEFAULT_MAX_CALLS_PER_HOUR, windowMs: HOUR_MS, now });
  const ledger = createDraftLedger();
  const maxOpen = deps.maxOpenDrafts ?? DEFAULT_MAX_OPEN_DRAFTS;
  let tail: Promise<unknown> = Promise.resolve();

  const serialize = <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };

  async function existingReview(prepared: Prepared, state: RegistryState): Promise<LearnResult | undefined> {
    const row = await deps.reviews.get(prepared.name, prepared.digest);
    if (!row) return undefined;
    if (row.status === 'rejected') {
      return fail('rejected_digest', 'these exact bytes were rejected by the reviewer; change the content to submit again', {
        digest: prepared.digest,
        verdict: prepared.verdict,
      });
    }
    if (row.status === 'approved') {
      return fail('already_reviewed', 'these exact bytes already have an approved review; nothing to submit', {
        digest: prepared.digest,
        verdict: prepared.verdict,
      });
    }
    const waiting = state.drafts.includes(prepared.name) && state.pending.includes(prepared.name);
    if (!waiting) return undefined;
    return {
      ok: true,
      name: prepared.name,
      digest: prepared.digest,
      verdict: prepared.verdict,
      state: 'pending_review',
      review: 'already_pending',
      flags: prepared.soft.map((finding) => finding.ruleId),
    };
  }

  async function seedFlags(prepared: Prepared): Promise<void> {
    if (prepared.soft.length === 0) return;
    const findings = [...prepared.findings, ...prepared.soft];
    await deps.reviews.upsertPending(prepared.name, prepared.digest, 'suspicious', JSON.stringify(findings), now());
  }

  async function write(prepared: Prepared): Promise<LearnFailure | undefined> {
    try {
      await deps.writer.commit({ name: prepared.name, replace: false, files: prepared.files });
      return undefined;
    } catch (error: unknown) {
      const kind = error instanceof SkillUploadError ? error.kind : 'io';
      if (kind === 'exists') return fail('exists', 'a skill with this name already exists; updating is not supported yet');
      if (kind === 'read-only') return fail('unavailable', 'the learn directory is not writable');
      return fail('write_failed', 'the draft could not be written');
    }
  }

  async function finish(caller: LearnCaller, prepared: Prepared): Promise<LearnSuccess> {
    ledger.own(prepared.name, caller.profile);
    let refreshFailed = false;
    try {
      await deps.registry.refresh();
    } catch {
      refreshFailed = true;
    }
    const row = await deps.reviews.get(prepared.name, prepared.digest).catch(() => null);
    const base: LearnSuccess = {
      ok: true,
      name: prepared.name,
      digest: prepared.digest,
      verdict: prepared.verdict,
      state: 'pending_review',
      review: row?.status === 'pending' ? 'requested' : 'not_confirmed',
      flags: prepared.soft.map((finding) => finding.ruleId),
    };
    return refreshFailed ? { ...base, refreshFailed: true } : base;
  }

  async function commitDraft(caller: LearnCaller, prepared: Prepared): Promise<LearnResult> {
    const state = await readState(deps);
    if ('ok' in state) return state;
    const known = await existingReview(prepared, state).catch(() => fail('unavailable', 'review state could not be read'));
    if (known) return known;
    const collision = state.taken.has(fold(prepared.name)) || (await deps.writer.exists(prepared.name).catch(() => true));
    if (collision) return fail('exists', 'a skill with this name already exists; updating is not supported yet');
    if (ledger.openFor(caller.profile, state.pending.filter((name) => state.drafts.includes(name))) >= maxOpen) {
      return fail('quota_exceeded', `too many open drafts (limit ${maxOpen}); wait for review decisions`, { quota: 'drafts_full' });
    }
    await seedFlags(prepared);
    const failed = await write(prepared);
    return failed ?? finish(caller, prepared);
  }

  async function run(caller: LearnCaller, draft: LearnDraft): Promise<LearnResult> {
    if (!limiter.take(caller.profile)) {
      return fail('quota_exceeded', 'too many skill__learn calls this hour; retry later', { quota: 'rate_limited' });
    }
    try {
      const prepared = await prepare(draft, deps.rules ?? defaultRulesSource);
      if ('ok' in prepared) return prepared;
      return await serialize(() => commitDraft(caller, prepared));
    } catch {
      return fail('unavailable', 'the draft could not be processed; try again later');
    }
  }

  return {
    async learn(caller, draft) {
      const result = await run(caller, draft);
      deps.audit(auditEvent(caller, draft?.name, result));
      return result;
    },
    refuse(caller, name, message) {
      const result = limiter.take(caller.profile)
        ? fail('invalid_input', message)
        : fail('quota_exceeded', 'too many skill__learn calls this hour; retry later', { quota: 'rate_limited' });
      deps.audit(auditEvent(caller, name, result));
      return result;
    },
  };
}

function auditEvent(caller: LearnCaller, name: unknown, result: LearnResult): LearnAuditEvent {
  const skill = typeof name === 'string' ? name.slice(0, MAX_AUDIT_NAME_LENGTH) : '';
  const base = { profile: caller.profile, tokenId: caller.tokenId, tool: LEARN_TOOL_NAME, skill } as const;
  if (result.ok) {
    return {
      ...base,
      digest: result.digest,
      verdict: result.verdict,
      quota: 'ok',
      outcome: result.review === 'already_pending' ? 'already_pending' : 'created',
    };
  }
  return {
    ...base,
    ...(result.digest ? { digest: result.digest } : {}),
    ...(result.verdict ? { verdict: result.verdict } : {}),
    quota: result.quota ?? 'ok',
    outcome: result.code,
  };
}
