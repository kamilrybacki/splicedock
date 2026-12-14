import type { McpGuardRepository } from '../../contracts/outbound/mcp-guard.js';
import type { SecretMatcher } from '../../contracts/outbound/secret-matcher.js';

export interface GuardCaller {
  readonly profile: string;
  readonly agent: string | null;
  readonly authenticated: boolean;
  readonly tokenId: string | null;
}

export type CallVerdict =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: 'anonymous-caller' | 'not-admitted' | 'sensitive-session' | 'sensitivity-unavailable' | 'outbound-secret'; readonly ruleIds?: readonly string[] };

export interface CallGuardDeps {
  readonly repo: McpGuardRepository;
  readonly enabled: boolean;
  readonly now: () => number;
  /** How long a sensitive read taints a (profile, agent, token) key. */
  readonly ttlMs: number;
  readonly secrets: SecretMatcher;
}

export interface CallGuard {
  checkCall(input: { caller: GuardCaller; subjectKey: string; args: unknown }): Promise<CallVerdict>;
  /** Whether a subject is currently admitted (always true when the guard is off). */
  isAdmitted(subjectKey: string): Promise<boolean>;
  /** Mark BEFORE running the sensitive read so no interleaving allows both. False = could not key the caller. */
  recordSensitiveRead(caller: GuardCaller): Promise<boolean>;
}

const MAX_DEPTH = 8;
const MAX_STRINGS = 2000;

function collectStrings(value: unknown, out: string[], depth = 0): void {
  if (out.length >= MAX_STRINGS || depth > MAX_DEPTH) return;
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) collectStrings(v, out, depth + 1);
  else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) { out.push(k); collectStrings(v, out, depth + 1); }
  }
}

const keyOf = (c: GuardCaller) => ({ profile: c.profile, agent: c.agent ?? '', tokenId: c.tokenId ?? '' });

export function createCallGuard(deps: CallGuardDeps): CallGuard {
  const { repo, secrets } = deps;
  const admitted = async (subjectKey: string): Promise<boolean> => {
    const gen = await repo.getGeneration(subjectKey);
    return gen !== null && (await repo.isAdmitted(subjectKey, gen.subjectDigest));
  };
  return {
    isAdmitted: async subjectKey => !deps.enabled || admitted(subjectKey),
    async checkCall({ caller, subjectKey, args }) {
      if (!deps.enabled) return { allowed: true };
      if (!caller.authenticated || !caller.tokenId) return { allowed: false, reason: 'anonymous-caller' };
      if (!(await admitted(subjectKey))) return { allowed: false, reason: 'not-admitted' };
      try {
        if (await repo.isSensitive(keyOf(caller), deps.now())) return { allowed: false, reason: 'sensitive-session' };
      } catch {
        return { allowed: false, reason: 'sensitivity-unavailable' };
      }
      const strings: string[] = [];
      collectStrings(args, strings);
      const ruleIds = new Set<string>();
      for (const s of strings) for (const id of await secrets.match(s)) ruleIds.add(id);
      if (ruleIds.size > 0) return { allowed: false, reason: 'outbound-secret', ruleIds: [...ruleIds].sort() };
      return { allowed: true };
    },
    async recordSensitiveRead(caller) {
      if (!deps.enabled || !caller.authenticated || !caller.tokenId) return false;
      await repo.markSensitive(keyOf(caller), deps.now() + deps.ttlMs);
      return true;
    },
  };
}
