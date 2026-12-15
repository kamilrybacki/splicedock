// Composition root: resolves the skill LLM-judge endpoint on every call. Env wins
// (SPLICEDOCK_SKILLS_JUDGE_*), else the operator's panel settings plus the stored key.
// Returns undefined when unconfigured; the semantic port then reports "unavailable"
// and new skills stay pending_review. Never throws and never logs a value.

import { loadSkillsJudgeConfig, type SkillsJudgeConfig } from './services/code-mode/judge.js';
import { judgeUrlAllowed, type ScanPolicy } from './services/skills/scan-policy/index.js';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_CHARS = 16_000;

export interface SkillsJudgeResolverDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly policy: { current(): Promise<ScanPolicy> };
  readonly modelOverride?: () => Promise<string | undefined>;
  readonly key: { getKey(): Promise<string | undefined> };
}

function fromEnv(env: Readonly<Record<string, string | undefined>>): SkillsJudgeConfig | undefined {
  if (!env.SPLICEDOCK_SKILLS_JUDGE_MODEL?.trim() || !env.SPLICEDOCK_SKILLS_JUDGE_BASE_URL?.trim()) return undefined;
  try {
    return loadSkillsJudgeConfig(env as NodeJS.ProcessEnv);
  } catch {
    return undefined; // a malformed env must not take the scanner down; the panel may still configure it
  }
}

export function createSkillsJudgeResolver(d: SkillsJudgeResolverDeps): () => Promise<SkillsJudgeConfig | undefined> {
  return async () => {
    const envConfig = fromEnv(d.env);
    const model = await d.modelOverride?.();
    if (envConfig !== undefined) return { ...envConfig, model: model ?? envConfig.model };
    const { judge } = await d.policy.current();
    if (judge.baseUrl === undefined || judge.model === undefined) return undefined;
    if (!judgeUrlAllowed(judge.baseUrl) || /[?#]/.test(judge.baseUrl)) return undefined;
    return {
      baseUrl: judge.baseUrl.replace(/\/+$/, ''),
      model: model ?? judge.model,
      apiKey: await d.key.getKey(),
      timeoutMs: judge.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxChars: judge.maxChars ?? DEFAULT_MAX_CHARS,
    };
  };
}
