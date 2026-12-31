import { guardOn } from './guard-switch.js';
import type { McpGuardRepository } from '../../contracts/outbound/mcp-guard.js';
import { inspectResult } from './inbound.js';
import { changedEvidenceSources } from './snapshot-facts.js';
import type { SecretMatcher } from '../../contracts/outbound/secret-matcher.js';
import type { SecretMasker } from '../../contracts/outbound/secret-masker.js';
import type { ToolResult } from '../../contracts/outbound/tool-result.js';
import { countSecrets, hasPlaceholder, maskResult, type MaskedResult } from './mask-result.js';

export interface GuardCaller {
  readonly profile: string;
  readonly agent: string | null;
  readonly authenticated: boolean;
  readonly tokenId: string | null;
}

export type CallVerdict =
  | { readonly allowed: true; readonly generation?: number }
  | {
      readonly allowed: false;
      readonly reason: 'anonymous-caller' | 'guard-unavailable' | 'not-admitted' | 'sensitive-session' | 'sensitivity-unavailable' | 'outbound-secret' | 'outbound-uninspectable' | 'evidence-stale';
      readonly ruleIds?: readonly string[];
      /** evidence-stale only: a newer snapshot revision than the admission's ('revision') or a missing/aged snapshot ('snapshot'). */
      readonly cause?: EvidenceStaleCause;
      /** evidence-stale only: source names behind the cause (configuration, never feed content); absent when unknown. */
      readonly staleSources?: readonly string[];
    };

/** An upstream result: what may be passed on, with secrets masked, or why nothing may. */
export type ResultVerdict =
  | ({ readonly ok: true } & MaskedResult)
  | { readonly ok: false; readonly reason: 'result-too-large' | 'unsupported-content' | 'result-secret' };

/** Masks secrets in results instead of blocking them. */
export interface Masking {
  readonly masker: SecretMasker;
  /** A runtime switch. Off: a result with a secret is blocked. */
  readonly enabled: () => Promise<boolean>;
  /** The masker failed, so the guard blocks what the patterns match. The reason never has content in it. */
  readonly onUnavailable?: (reason: string) => void;
  /** Observation only: the arguments of an allowed call have secrets in them that no pattern knows. */
  readonly onOutboundSecret?: (info: { readonly subjectKey: string; readonly count: number }) => void;
}

export type EvidenceStaleCause = 'revision' | 'snapshot';

/** Why a subject's result may not be released. Fixed enum: safe in logs, audit rules and metric labels. */
export type ReleaseDenial = 'not-admitted' | 'generation-changed' | 'evidence-stale' | 'guard-unavailable';

/** Fixed enum of operational signals: safe as a metric label (never carries caller or subject data). */
export type GuardEvent =
  | 'allow'
  | 'deny_anonymous_caller'
  | 'deny_guard_unavailable'
  | 'deny_not_admitted'
  | 'deny_sensitive_session'
  | 'deny_sensitivity_unavailable'
  | 'deny_evidence_stale'
  | 'deny_outbound_secret'
  | 'deny_outbound_uninspectable'
  | 'deny_outbound_placeholder'
  | 'observe_outbound_secret'
  | 'mask_result_secret'
  | 'mask_unavailable'
  | 'deny_result_secret'
  | 'deny_result_too_large'
  | 'deny_unsupported_content';

export interface CallGuardDeps {
  /** Observation only; a throwing sink never affects the verdict. */
  readonly onEvent?: (event: GuardEvent) => void;
  readonly repo: McpGuardRepository;
  /** A function lets a runtime switch flip the guard; a throwing read counts as enabled (fail closed). */
  readonly enabled: boolean | (() => Promise<boolean>);
  readonly now: () => number;
  /** How long a sensitive read taints a (profile, agent, token) key. */
  readonly ttlMs: number;
  readonly secrets: SecretMatcher;
  /** Opt-in: without it, a result with a secret is blocked. */
  readonly masking?: Masking;
  /** Opt-in: whether the evidence the admission relied on is still current. Checked at dispatch and release; a throw fails closed. */
  readonly evidenceFresh?: () => Promise<boolean>;
  /** Opt-in: token of the evidence revision now current. An admission bound to another (or no) revision is re-assessed, and denied if still behind. */
  readonly currentEvidence?: () => Promise<string | null>;
  /** Fired (observation only) when a call is denied for a revision mismatch, so a re-probe can be nudged. */
  readonly onEvidenceStale?: () => void;
  /** Opt-in, diagnostics only: required sources whose snapshot is missing or aged; read on a 'snapshot' deny, a throw is ignored. */
  readonly staleSources?: () => Promise<readonly string[]>;
  /**
   * Re-assess one subject whose admission is bound to an older evidence revision, so the call in hand
   * can wait for the new binding instead of being denied. Must bound its own duration.
   */
  readonly reassess?: (subjectKey: string) => Promise<void>;
  /** Upper bound for one upstream result; defaults to 1 MiB. */
  readonly maxResultBytes?: number;
}

export interface CallGuard {
  checkCall(input: { caller: GuardCaller; subjectKey: string; args: unknown }): Promise<CallVerdict>;
  /** What `checkCall` would say now, without counting it. Nobody has to be asked about a call that is refused afterwards. */
  previewCall(input: { caller: GuardCaller; subjectKey: string; args: unknown }): Promise<CallVerdict>;
  /**
   * Inspect an upstream result before it is returned or spilled, and mask its secrets. Unchanged when the guard is off. With
   * `allowSecrets` it only has to be small enough and of a known kind: the operator has said that this server hands out secrets.
   */
  checkResult(result: ToolResult, options?: { readonly allowSecrets?: boolean }): Promise<ResultVerdict>;
  /**
   * Whether the arguments of a call, of any driver, have a placeholder in them. An agent that read a masked value and
   * writes it back would replace the real one with `[secret-1a2b]`. Always false while nothing is masked.
   */
  sendsPlaceholder(args: unknown): Promise<boolean>;
  /** Whether a subject is currently admitted (always true when the guard is off). */
  isAdmitted(subjectKey: string, generation?: number): Promise<boolean>;
  /** The same check as isAdmitted, naming the cause; null = admitted. */
  releaseDenial(subjectKey: string, generation?: number): Promise<ReleaseDenial | null>;
  /** Mark BEFORE running the sensitive read so no interleaving allows both. False = could not key the caller. */
  recordSensitiveRead(caller: GuardCaller): Promise<boolean>;
}

const MAX_DEPTH = 8;
const MAX_STRINGS = 2000;

/** Collects every string; false when a limit was hit, i.e. coverage is incomplete. */
function collectStrings(value: unknown, out: string[], depth = 0): boolean {
  if (out.length >= MAX_STRINGS || depth > MAX_DEPTH) return false;
  if (typeof value === 'string') { out.push(value); return true; }
  let complete = true;
  if (Array.isArray(value)) {
    for (const v of value) complete = collectStrings(v, out, depth + 1) && complete;
  } else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (out.length >= MAX_STRINGS) return false;
      out.push(k);
      complete = collectStrings(v, out, depth + 1) && complete;
    }
  }
  return complete;
}

const keyOf = (c: GuardCaller) => ({ profile: c.profile, agent: c.agent ?? '', tokenId: c.tokenId ?? '' });

export function createCallGuard(deps: CallGuardDeps): CallGuard {
  const { repo, secrets } = deps;
  type Admitted = { readonly generation: number; readonly evidence: string | null };
  type Lost = 'not-admitted' | 'generation-changed';
  /** The admitted generation, or why there is none. When `expected` is given the generation must still be that one. */
  const admittedGeneration = async (subjectKey: string, expected?: number): Promise<Admitted | Lost> => {
    // ONE read: generation, digest and admission come from the same row, so a revoke plus a re-admit
    // between two reads cannot make a released result pass as admitted.
    const gen = await repo.getGeneration(subjectKey);
    if (gen === null) return 'not-admitted';
    if (expected !== undefined && gen.generation !== expected) return 'generation-changed';
    if (gen.admittedGeneration !== gen.generation) return 'not-admitted';
    return { generation: gen.generation, evidence: gen.admittedEvidence ?? null };
  };
  const boundTo = (admitted: Admitted, now: string | null): boolean => now !== null && admitted.evidence === now;
  /**
   * The admission as bound to the revision current now. When it is behind, the subject is re-assessed
   * once and both are read again; `stale` says it still is behind, a `Lost` cause that it lost its admission.
   * Throws when unreadable.
   */
  const rebound = async (subjectKey: string, admitted: Admitted, expected?: number): Promise<(Admitted & { stale: boolean }) | Lost> => {
    const read = deps.currentEvidence;
    if (!read) return { ...admitted, stale: false };
    const now = await read();
    if (boundTo(admitted, now)) return { ...admitted, stale: false };
    let latest = admitted;
    if (deps.reassess && now !== null) {
      // A failed re-assessment changes nothing: the re-read below still finds the old binding.
      await deps.reassess(subjectKey).catch(() => {});
      // Pinned to the generation held before waiting: the call was routed to that one, not a successor.
      // Revision first, admission last: a revoke that lands during the revision read is still seen.
      const fresh = await read();
      const after = await admittedGeneration(subjectKey, expected ?? admitted.generation);
      if (typeof after === 'string') return after;
      if (boundTo(after, fresh)) return { ...after, stale: false };
      latest = after;
    }
    try { deps.onEvidenceStale?.(); } catch { /* observation only */ }
    return { ...latest, stale: true };
  };
  // Results already passed the byte budget, so scanning every string is bounded; failing to scan blocks.
  const resultHasSecret = async (result: ToolResult): Promise<boolean> => {
    const strings: string[] = [];
    const complete = collectStrings(result.content, strings) && collectStrings(result.structuredContent, strings);
    try {
      for (const s of strings) if ((await secrets.match(s)).length > 0) return true;
    } catch {
      return true;
    }
    return !complete;
  };
  /** Masking that is configured and switched on. An unreadable switch counts as on, as in the other runtime switches. */
  const activeMasking = async (): Promise<Masking | undefined> => {
    if (!deps.masking) return undefined;
    try { return (await deps.masking.enabled()) ? deps.masking : undefined; } catch { return deps.masking; }
  };
  const unavailable = (masking: Masking, err: unknown): void => {
    emit('mask_unavailable');
    try { masking.onUnavailable?.(err instanceof Error ? err.message : 'unknown'); } catch { /* observation only */ }
  };
  /** Counts, but never blocks: more calls carry a credential on purpose than the patterns stop today. */
  const observeArguments = async (subjectKey: string, args: unknown): Promise<void> => {
    const masking = await activeMasking();
    if (!masking) return;
    try {
      const count = await countSecrets(args, masking.masker);
      if (count === 0) return;
      emit('observe_outbound_secret');
      masking.onOutboundSecret?.({ subjectKey, count });
    } catch (err) {
      unavailable(masking, err);
    }
  };
  const emit = (event: GuardEvent): void => {
    try { deps.onEvent?.(event); } catch { /* observation only */ }
  };
  const settle = (verdict: CallVerdict): CallVerdict => {
    emit(verdict.allowed ? 'allow' : (`deny_${verdict.reason.replaceAll('-', '_')}` as GuardEvent));
    return verdict;
  };
  // A storage failure hides the tool: failing closed, never open.
  const releaseDenial = async (subjectKey: string, generation?: number): Promise<ReleaseDenial | null> => {
    if (!(await guardOn(deps.enabled))) return null;
    try {
      const admitted = await admittedGeneration(subjectKey, generation);
      if (typeof admitted === 'string') return admitted;
      // Release (a generation is given) re-checks freshness and revision; the tools/list filter does not.
      if (generation === undefined) return null;
      const current = await rebound(subjectKey, admitted, generation);
      if (typeof current === 'string') return current;
      if (current.stale) return 'evidence-stale';
      // After the wait above: a snapshot can age out while a re-assessment runs.
      if (deps.evidenceFresh && !(await deps.evidenceFresh())) return 'evidence-stale';
      // The checks above await: re-read both so a publish or revoke that landed meanwhile blocks the release.
      const latest = deps.currentEvidence ? await deps.currentEvidence() : current.evidence;
      const after = await admittedGeneration(subjectKey, generation);
      if (typeof after === 'string') return after;
      return after.evidence === current.evidence && (!deps.currentEvidence || boundTo(after, latest)) ? null : 'evidence-stale';
    } catch {
      return 'guard-unavailable';
    }
  };
  return {
    releaseDenial,
    isAdmitted: async (subjectKey, generation) => (await releaseDenial(subjectKey, generation)) === null,
    async sendsPlaceholder(args) {
      if (!(await guardOn(deps.enabled)) || !(await activeMasking()) || !hasPlaceholder(args)) return false;
      emit('deny_outbound_placeholder');
      return true;
    },
    async checkResult(result, { allowSecrets = false } = {}) {
      if (!(await guardOn(deps.enabled))) return { ok: true, result, masked: 0 };
      const v = inspectResult(result, { maxBytes: deps.maxResultBytes ?? 1_048_576 });
      if (!v.ok) {
        emit(`deny_${v.reason.replaceAll('-', '_')}` as GuardEvent);
        return { ok: false, reason: v.reason };
      }
      if (allowSecrets) return { ok: true, result, masked: 0 };
      const masking = await activeMasking();
      if (masking) {
        try {
          const clean = await maskResult(result, masking.masker);
          if (clean === null) {
            emit('deny_result_secret');
            return { ok: false, reason: 'result-secret' };
          }
          if (clean.masked > 0) emit('mask_result_secret');
          return { ok: true, ...clean };
        } catch (err) {
          unavailable(masking, err);
        }
      }
      if (await resultHasSecret(result)) {
        emit('deny_result_secret');
        return { ok: false, reason: 'result-secret' };
      }
      return { ok: true, result, masked: 0 };
    },
    async checkCall(input) {
      if (!(await guardOn(deps.enabled))) return { allowed: true };
      const verdict = settle(await decide(input));
      // Not awaited: the call doesn't wait for something that can't stop it.
      if (verdict.allowed) void observeArguments(input.subjectKey, input.args);
      return verdict;
    },
    previewCall: async input => ((await guardOn(deps.enabled)) ? await decide(input) : { allowed: true }),
    async recordSensitiveRead(caller) {
      if (!(await guardOn(deps.enabled)) || !caller.authenticated || !caller.tokenId) return false;
      await repo.markSensitive(keyOf(caller), deps.now() + deps.ttlMs);
      return true;
    },
  };
  /** Deny for a revision mismatch, naming the sources whose revision moved (diagnostics; never throws). */
  async function revisionStale(admittedEvidence: string | null): Promise<CallVerdict> {
    let staleSources: readonly string[] | undefined;
    try {
      staleSources = changedEvidenceSources(admittedEvidence, (await deps.currentEvidence?.()) ?? null);
    } catch {
      staleSources = undefined;
    }
    return { allowed: false, reason: 'evidence-stale', cause: 'revision', ...(staleSources ? { staleSources } : {}) };
  }
  /** Deny for a missing or aged snapshot, naming the sources when the hook can tell (never throws). */
  async function snapshotStale(): Promise<CallVerdict> {
    let staleSources: readonly string[] | undefined;
    try {
      staleSources = deps.staleSources ? await deps.staleSources() : undefined;
    } catch {
      staleSources = undefined;
    }
    return { allowed: false, reason: 'evidence-stale', cause: 'snapshot', ...(staleSources ? { staleSources } : {}) };
  }
  async function decide({ caller, subjectKey, args }: { caller: GuardCaller; subjectKey: string; args: unknown }): Promise<CallVerdict> {
    if (!caller.authenticated || !caller.tokenId) return { allowed: false, reason: 'anonymous-caller' };
    let generation: number;
    try {
      const admitted = await admittedGeneration(subjectKey);
      if (typeof admitted === 'string') return { allowed: false, reason: 'not-admitted' };
      const current = await rebound(subjectKey, admitted);
      if (typeof current === 'string') return { allowed: false, reason: 'not-admitted' };
      if (current.stale) return await revisionStale(current.evidence);
      generation = current.generation;
    } catch {
      return { allowed: false, reason: 'guard-unavailable' };
    }
    if (deps.evidenceFresh) {
      try {
        if (!(await deps.evidenceFresh())) return await snapshotStale();
      } catch {
        return { allowed: false, reason: 'guard-unavailable' };
      }
    }
    try {
      if (await repo.isSensitive(keyOf(caller), deps.now())) return { allowed: false, reason: 'sensitive-session' };
    } catch {
      return { allowed: false, reason: 'sensitivity-unavailable' };
    }
    const strings: string[] = [];
    if (!collectStrings(args, strings)) return { allowed: false, reason: 'outbound-uninspectable' };
    const ruleIds = new Set<string>();
    try {
      for (const s of strings) for (const id of await secrets.match(s)) ruleIds.add(id);
    } catch {
      return { allowed: false, reason: 'guard-unavailable' };
    }
    if (ruleIds.size > 0) return { allowed: false, reason: 'outbound-secret', ruleIds: [...ruleIds].sort() };
    return { allowed: true, generation };
  }
}
