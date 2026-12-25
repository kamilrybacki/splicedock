import { approvalTtlMsFromEnv, grantsEnabledFromEnv, logFormatFromEnv, logLevelFromEnv, type Env } from './env-config.js';
import { drainTimeoutMs } from './shutdown.js';
import { isValidSecret } from './common/secret-limits.js';
import { vapidProblem } from './services/approvals/adapters/push/web/notifier.js';
import { isLocalSidecar } from './services/code-mode/adapters/http/preflight.js';
import { loadSkillsJudgeConfig } from './services/code-mode/judge.js';
import { STARTER_PACK_IDS, unknownStarterPacks } from './services/dockwatch-sources/starter-pack.js';

/**
 * Names the variables whose value the gateway cannot use, and what applies instead. Without
 * this it would ignore them silently. A value that has to stop the start throws in its reader.
 */
export function envWarnings(env: Env): string[] {
  const value = (name: string): string | undefined => env[name]?.trim() || undefined;
  const warnings: string[] = [];
  const unless = (usable: boolean, name: string, text: string): void => {
    if (value(name) !== undefined && !usable) warnings.push(`${name} ${text}`);
  };

  unless(logLevelFromEnv(env) !== undefined, 'SPLICEDOCK_LOG_LEVEL', 'is not debug, info, warn or error; observability.logging.level applies');
  unless(logFormatFromEnv(env) !== undefined, 'SPLICEDOCK_LOG_FORMAT', 'is not json or pretty; observability.logging.format applies');
  unless(approvalTtlMsFromEnv(env) !== undefined, 'APPROVAL_TTL_SEC', 'is not a whole number of seconds above 0; server.consent.approval_ttl_seconds applies');
  unless(drainTimeoutMs(env) === Number(value('SPLICEDOCK_DRAIN_TIMEOUT_MS')), 'SPLICEDOCK_DRAIN_TIMEOUT_MS', `is not a number of milliseconds; ${drainTimeoutMs({})} applies`);
  unless(grantsEnabledFromEnv(env) || /^(0|false|off|no)$/i.test(value('SPLICEDOCK_GRANTS') ?? ''), 'SPLICEDOCK_GRANTS', 'turns learned grants on only with the value 1; they stay off');
  unless(unknownStarterPacks(env['SPLICEDOCK_DOCKWATCH_STARTER_PACK']).length === 0, 'SPLICEDOCK_DOCKWATCH_STARTER_PACK', `knows only true, ${STARTER_PACK_IDS.join(' and ')}; other names are ignored`);

  unless(/^https?:\/\//i.test(value('VAULT_ADDR') ?? ''), 'VAULT_ADDR', 'is not an http:// or https:// address; the gateway cannot read vault: references');
  unless(isValidSecret(value('SPLICEDOCK_URLHAUS_AUTH_KEY') ?? ''), 'SPLICEDOCK_URLHAUS_AUTH_KEY', 'cannot be a key; the gateway does not fetch the URLhaus feed');
  for (const name of Object.keys(env).filter(name => name.startsWith('SPLICEDOCK_SOURCE_SECRET_'))) {
    unless(isValidSecret(value(name) ?? ''), name, 'cannot be a key; the gateway does not fetch its threat source');
  }

  const push = vapidProblem(env);
  if (push) warnings.push(`Phone notifications do not work: ${push}`);

  if (['MODEL', 'BASE_URL', 'TIMEOUT_MS', 'MAX_CHARS'].some(name => value(`SPLICEDOCK_SKILLS_JUDGE_${name}`))) {
    try { loadSkillsJudgeConfig(env as NodeJS.ProcessEnv); }
    catch (error) { warnings.push(`${error instanceof Error ? error.message : String(error)}; the connection from the admin UI applies`); }
  }

  const preflight = value('SPLICEDOCK_CODE_MODE_PREFLIGHT');
  if (preflight && preflight !== 'off') {
    unless(['observe', 'enforce'].includes(preflight), 'SPLICEDOCK_CODE_MODE_PREFLIGHT', 'is not off, observe or enforce; the gateway refuses the scripts of its profiles');
    if (!value('SPLICEDOCK_CODE_MODE_MOCK_URL')) warnings.push('SPLICEDOCK_CODE_MODE_PREFLIGHT needs SPLICEDOCK_CODE_MODE_MOCK_URL; the gateway refuses the scripts of its profiles');
    for (const name of ['SPLICEDOCK_CODE_MODE_MOCK_URL', 'SPLICEDOCK_CODE_MODE_REVIEW_URL']) {
      unless(isLocalSidecar(value(name) ?? ''), name, 'is not an address on http://127.0.0.1 or http://[::1]; the gateway refuses the scripts of its profiles');
    }
    if (!value('SPLICEDOCK_CODE_MODE_PREFLIGHT_PROFILES')) warnings.push('SPLICEDOCK_CODE_MODE_PREFLIGHT has no effect without SPLICEDOCK_CODE_MODE_PREFLIGHT_PROFILES');
  }
  return warnings;
}
