// Composition root: adapts the operator secret stores to the admin UI's structural port.
import type { FeatureSecretsPort, SecretFieldView } from './services/admin/adapters/fastify/web/types.js';
import type { SecretStore } from './services/runtime-settings/secrets.js';

const URLHAUS_ID = 'urlhaus';
const SKILLS_JUDGE_ID = 'skills-judge';

export interface UrlhausSecretField {
  readonly store: SecretStore;
  /** Env var that overrides the stored value (the feed's auth_key_env). */
  readonly envName: string;
  /** False when no admin token exists to derive the encryption key from. */
  readonly available: boolean;
}

export interface SkillsJudgeSecretField extends UrlhausSecretField {
  /** Runs after a stored key changed (drop the policy cache, tell sibling replicas). Never carries the value. */
  readonly onChange: () => Promise<unknown>;
}

export interface FeatureSecretsDeps {
  /** Absent when no urlhaus feed is configured: nothing to manage. */
  readonly urlhaus: UrlhausSecretField | undefined;
  /** Absent when the skills judge key is not managed from the panel. */
  readonly skillsJudge?: SkillsJudgeSecretField;
  /** Re-assess admissions so a changed key takes effect without waiting for the next probe. */
  readonly onChange: () => Promise<unknown>;
  /** Run the feed now (and reset its timer) so a corrected key does not wait out the refresh interval. */
  readonly onKeyChanged?: () => void;
  readonly warn: (message: string) => void;
}

interface Field {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly spec: UrlhausSecretField;
  /** Side effects after a successful write; must not throw. */
  readonly changed: () => Promise<void>;
}

export function createFeatureSecretsPort(d: FeatureSecretsDeps): FeatureSecretsPort {
  // The error is dropped on purpose: only a fixed message is logged, never anything that could carry a value.
  const urlhausChanged = async (): Promise<void> => {
    try { d.onKeyChanged?.(); } catch { d.warn('secret change saved; immediate feed run could not be started'); }
    try { await d.onChange(); } catch { d.warn('secret change saved; admission re-check failed'); }
  };
  const judge = d.skillsJudge;
  const judgeChanged = async (): Promise<void> => {
    try { await judge?.onChange(); } catch { d.warn('skills judge key saved; policy refresh failed'); }
  };
  const fields: Field[] = [];
  if (d.urlhaus) {
    fields.push({
      id: URLHAUS_ID,
      label: 'URLhaus Auth-Key',
      description: 'abuse.ch key for the urlhaus:hosts indicator feed. Without a key the feed stays idle; it is required only if urlhaus:hosts is listed in indicator_sources.',
      spec: d.urlhaus,
      changed: urlhausChanged,
    });
  }
  if (judge) {
    fields.push({
      id: SKILLS_JUDGE_ID,
      label: 'Skills LLM-judge API key',
      description: 'Bearer key for the OpenAI-compatible endpoint that runs the LLM-judge skill-scan criteria. Write-only; an environment value wins over a stored one.',
      spec: judge,
      changed: judgeChanged,
    });
  }
  const find = (id: string): Field | undefined => fields.find((f) => f.id === id);
  return {
    async list(): Promise<readonly SecretFieldView[]> {
      return Promise.all(fields.map(async (f): Promise<SecretFieldView> => {
        const s = await f.spec.store.status();
        return {
          id: f.id, label: f.label, description: f.description, envName: f.spec.envName,
          state: s.state, envSet: s.envSet, uiStored: s.uiStored,
          available: f.spec.available,
          updatedAt: s.updatedAt, updatedBy: s.updatedBy,
        };
      }));
    },
    async set(id, value, actor) {
      const f = find(id);
      if (!f) return { ok: false, reason: 'unknown' };
      const r = await f.spec.store.set(value, actor);
      if (!r.ok) return r;
      await f.changed();
      return { ok: true };
    },
    async clear(id, actor) {
      const f = find(id);
      if (!f) return { ok: false, reason: 'unknown' };
      await f.spec.store.clear(actor);
      await f.changed();
      return { ok: true };
    },
  };
}
