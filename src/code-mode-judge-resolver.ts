import { loadJudgeConfig, type JudgeConfig, type SkillsJudgeConfig } from './services/code-mode/judge.js';
import type { CodeModePolicy } from './services/code-mode/judge-policy.js';

export type CodeModeJudgeState =
  | { readonly kind: 'off' | 'blocked' }
  | { readonly kind: 'active'; readonly config: JudgeConfig };

const PREFIX = 'SPLICEDOCK_CODE_MODE_JUDGE';

function fallback(env: NodeJS.ProcessEnv): CodeModeJudgeState {
  try {
    const config = loadJudgeConfig(env);
    return config ? { kind: 'active', config } : { kind: 'off' };
  } catch {
    return { kind: 'blocked' };
  }
}

export function createCodeModeJudgeResolver(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly policy: () => Promise<CodeModePolicy | undefined>;
  readonly shared: () => Promise<SkillsJudgeConfig | undefined>;
  readonly warn: (reason: string) => void;
}): () => Promise<CodeModeJudgeState> {
  const { env } = options;
  let warned = false;
  let wasEnforcing = false;
  return async () => {
    const policy = await options.policy().catch(() => undefined);
    const mode = policy?.mode ?? env[PREFIX]?.trim();
    if (policy !== undefined && (!mode || mode === 'off')) {
      warned = false;
      wasEnforcing = false;
      return { kind: 'off' };
    }
    const merged = {
      ...env,
      [PREFIX]: mode,
      [`${PREFIX}_MODEL`]: policy?.model ?? env[`${PREFIX}_MODEL`],
      [`${PREFIX}_TIMEOUT_MS`]: policy?.timeoutMs?.toString() ?? env[`${PREFIX}_TIMEOUT_MS`],
      [`${PREFIX}_MAX_SCRIPT_CHARS`]: policy?.maxScriptChars?.toString() ?? env[`${PREFIX}_MAX_SCRIPT_CHARS`],
      [`${PREFIX}_MAX_STATIC_CALLS`]: policy?.maxStaticCalls?.toString() ?? env[`${PREFIX}_MAX_STATIC_CALLS`],
    };
    try {
      if (policy === undefined) throw new Error('Code Mode policy unavailable');
      // The Code Mode model applies to this plane only; the shared connection stays untouched.
      const shared = await options.shared();
      const connection = shared && policy.model ? { ...shared, model: policy.model } : shared;
      const config = loadJudgeConfig(merged, connection);
      if (config) {
        warned = false;
        wasEnforcing = config.mode === 'enforce';
        return { kind: 'active', config: {
          ...config, scriptPrompt: policy.scriptPrompt, tracePrompt: policy.tracePrompt, criteria: policy.criteria,
        } };
      }
    } catch (error) {
      if (!warned) options.warn(error instanceof Error ? error.message : String(error));
      warned = true;
    }
    const legacy = fallback(env);
    const needsEnforcement = mode === 'enforce' || (policy === undefined && wasEnforcing);
    if (legacy.kind === 'off' || (needsEnforcement && legacy.kind === 'active' && legacy.config.mode !== 'enforce')) {
      return { kind: 'blocked' };
    }
    return legacy;
  };
}
