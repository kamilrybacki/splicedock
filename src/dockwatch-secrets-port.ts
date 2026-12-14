// Composition root: adapts the operator secret store to the admin UI's structural port.
import type { FeatureSecretsPort, SecretFieldView } from './services/admin/adapters/fastify/web/types.js';
import type { SecretStore } from './services/runtime-settings/secrets.js';

const URLHAUS_ID = 'urlhaus';

export interface UrlhausSecretField {
  readonly store: SecretStore;
  /** Env var that overrides the stored value (the feed's auth_key_env). */
  readonly envName: string;
  /** False when no admin token exists to derive the encryption key from. */
  readonly available: boolean;
}

export interface FeatureSecretsDeps {
  /** Absent when no urlhaus feed is configured: nothing to manage. */
  readonly urlhaus: UrlhausSecretField | undefined;
  /** Re-assess admissions so a changed key takes effect without waiting for the next probe. */
  readonly onChange: () => Promise<unknown>;
  /** Run the feed now (and reset its timer) so a corrected key does not wait out the refresh interval. */
  readonly onKeyChanged?: () => void;
  readonly warn: (message: string) => void;
}

export function createFeatureSecretsPort(d: FeatureSecretsDeps): FeatureSecretsPort {
  const field = d.urlhaus;
  // The error is dropped on purpose: only a fixed message is logged, never anything that could carry a value.
  const changed = async (): Promise<void> => {
    try { d.onKeyChanged?.(); } catch { d.warn('secret change saved; immediate feed run could not be started'); }
    try { await d.onChange(); } catch { d.warn('secret change saved; admission re-check failed'); }
  };
  return {
    async list(): Promise<readonly SecretFieldView[]> {
      if (!field) return [];
      const s = await field.store.status();
      return [{
        id: URLHAUS_ID,
        label: 'URLhaus Auth-Key',
        description: 'abuse.ch key for the urlhaus:hosts indicator feed. Without a key the feed stays idle; it is required only if urlhaus:hosts is listed in indicator_sources.',
        envName: field.envName,
        state: s.state, envSet: s.envSet, uiStored: s.uiStored,
        available: field.available,
        updatedAt: s.updatedAt, updatedBy: s.updatedBy,
      }];
    },
    async set(id, value, actor) {
      if (!field || id !== URLHAUS_ID) return { ok: false, reason: 'unknown' };
      const r = await field.store.set(value, actor);
      if (!r.ok) return r;
      await changed();
      return { ok: true };
    },
    async clear(id, actor) {
      if (!field || id !== URLHAUS_ID) return { ok: false, reason: 'unknown' };
      await field.store.clear(actor);
      await changed();
      return { ok: true };
    },
  };
}
