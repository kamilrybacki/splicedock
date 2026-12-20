import { guardOn } from './guard-switch.js';
import type { McpGuardRepository } from '../../contracts/outbound/mcp-guard.js';
import { inspectResult } from './inbound.js';
import { changedEvidenceSources } from './snapshot-facts.js';
import type { SecretMatcher } from '../../contracts/outbound/secret-matcher.js';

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

export type EvidenceStaleCause = 'revision' | 'snapshot';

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
  /** Opt-in: whether the evidence the admission relied on is still current. Checked at dispatch and release; a throw fails closed. */
  readonly evidenceFresh?: () => Promise<boolean>;
  /** Opt-in: token of the evidence revision now current. An admission bound to another (or no) revision is denied until re-assessed. */
  readonly currentEvidence?: () => Promise<string | null>;
  /** Fired (observation only) when a call is denied for a revision mismatch, so a re-probe can be nudged. */
  readonly onEvidenceStale?: () => void;
  /** Opt-in, diagnostics only: required sources whose snapshot is missing or aged; read on a 'snapshot' deny, a throw is ignored. */
  readonly staleSources?: () => Promise<readonly string[]>;
  /** Upper bound for one upstream result; defaults to 1 MiB. */
  readonly maxResultBytes?: number;
}

export interface CallGuard {
  checkCall(input: { caller: GuardCaller; subjectKey: string; args: unknown }): Promise<CallVerdict>;
  /** Inspect an upstream result before it is returned or spilled; null = fine. Always null when the guard is off. */
  checkResult(result: unknown): Promise<'result-too-large' | 'unsupported-content' | 'result-secret' | null> | 'result-too-large' | 'unsupported-content' | 'result-secret' | null;
  /** Whether a subject is currently admitted (always true when the guard is off). */
  isAdmitted(subjectKey: string, generation?: number): Promise<boolean>;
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
  /** The admitted generation, or null. When `expected` is given the generation must still be that one. */
  const admittedGeneration = async (subjectKey: string, expected?: number): Promise<{ generation: number; evidence: string | null } | null> => {
    // ONE read: generation, digest and admission come from the same row, so a revoke plus a re-admit
    // between two reads cannot make a released result pass as admitted.
    const gen = await repo.getGeneration(subjectKey);
    if (gen === null || (expected !== undefined && gen.generation !== expected)) return null;
    if (gen.admittedGeneration !== gen.generation) return null;
    return { generation: gen.generation, evidence: gen.admittedEvidence ?? null };
  };
  /** True when the admission is bound to the revision that is current now. Throws when unreadable. */
  const revisionCurrent = async (admittedEvidence: string | null): Promise<boolean> => {
    if (!deps.currentEvidence) return true;
    const now = await deps.currentEvidence();
    const ok = now !== null && admittedEvidence !== null && now === admittedEvidence;
    if (!ok) { try { deps.onEvidenceStale?.(); } catch { /* observation only */ } }
    return ok;
  };
  // Results already passed the byte budget, so scanning every string is bounded; failing to scan blocks.
  const resultHasSecret = async (result: unknown): Promise<boolean> => {
    const strings: string[] = [];
    const r = result as { content?: unknown; structuredContent?: unknown };
    const complete = collectStrings(r.content, strings) && collectStrings(r.structuredContent, strings);
    try {
      for (const s of strings) if ((await secrets.match(s)).length > 0) return true;
    } catch {
      return true;
    }
    return !complete;
  };
  const emit = (event: GuardEvent): void => {
    try { deps.onEvent?.(event); } catch { /* observation only */ }
  };
  const settle = (verdict: CallVerdict): CallVerdict => {
    emit(verdict.allowed ? 'allow' : (`deny_${verdict.reason.replaceAll('-', '_')}` as GuardEvent));
    return verdict;
  };
  return {
    // A storage failure hides the tool: failing closed, never open.
    isAdmitted: async (subjectKey, generation) => {
      if (!(await guardOn(deps.enabled))) return true;
      try {
        const admitted = await admittedGeneration(subjectKey, generation);
        if (admitted === null) return false;
        // Release (a generation is given) re-checks freshness and revision; the tools/list filter does not.
        if (generation === undefined) return true;
        if (deps.evidenceFresh && !(await deps.evidenceFresh())) return false;
        if (!(await revisionCurrent(admitted.evidence))) return false;
        // The two checks above await: re-read once more so a revoke that landed meanwhile blocks the release.
        const after = await admittedGeneration(subjectKey, generation);
        return after !== null && after.evidence === admitted.evidence;
      } catch {
        return false;
      }
    },
    async checkResult(result) {
      if (!(await guardOn(deps.enabled))) return null;
      const v = inspectResult(result, { maxBytes: deps.maxResultBytes ?? 1_048_576 });
      if (!v.ok) {
        emit(`deny_${v.reason.replaceAll('-', '_')}` as GuardEvent);
        return v.reason;
      }
      if (await resultHasSecret(result)) {
        emit('deny_result_secret');
        return 'result-secret';
      }
      return null;
    },
    checkCall: async input => ((await guardOn(deps.enabled)) ? settle(await decide(input)) : { allowed: true }),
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
      if (admitted === null) return { allowed: false, reason: 'not-admitted' };
      generation = admitted.generation;
      if (!(await revisionCurrent(admitted.evidence))) return await revisionStale(admitted.evidence);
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
