// Operator-managed secrets (admin UI). Resolution order at every call: env (if non-blank) → encrypted DB
// value → none. Reads the repository directly on every call (no cache) so a replacement is live at once.
// The value is only ever returned by getKey(); status() and set() never carry it.

import type { RuntimeSettingsRepository } from '../../contracts/outbound/runtime-settings.js';
import { isValidSecret } from '../../common/secret-limits.js';
import { openSecret, sealSecret } from './secret-box.js';

export const URLHAUS_SECRET_KEY = 'secret.dockwatch.urlhaus';
export const SKILLS_JUDGE_SECRET_KEY = 'secret.skills.judge';

export type SecretState = 'env' | 'ui' | 'unreadable' | 'missing';
export interface SecretStatus {
  readonly state: SecretState;
  readonly envSet: boolean;
  readonly uiStored: 'set' | 'unreadable' | 'none';
  readonly updatedAt: number | null;
  readonly updatedBy: string | null;
}
export type SetResult = { readonly ok: true } | { readonly ok: false; readonly reason: 'invalid' | 'unavailable' };

export interface SecretStoreDeps {
  readonly repo: RuntimeSettingsRepository;
  /** Admin token the encryption key is derived from; undefined = storing is unavailable. */
  readonly token: string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly envName: string;
  readonly settingKey: string;
  readonly now: () => number;
}

export interface SecretStore {
  getKey(): Promise<string | undefined>;
  /** Fail-closed presence check: true if env is set or ANYTHING is stored (even unreadable or failing to read). */
  hasKey(): Promise<boolean>;
  status(): Promise<SecretStatus>;
  set(value: string, actor: string): Promise<SetResult>;
  clear(actor: string): Promise<void>;
}

type Stored = { readonly kind: 'none' } | { readonly kind: 'unreadable'; readonly at: number; readonly by: string } | { readonly kind: 'set'; readonly value: string; readonly at: number; readonly by: string };

export function createSecretStore(d: SecretStoreDeps): SecretStore {
  const envValue = (): string | undefined => {
    const v = d.env[d.envName]?.trim();
    return v ? v : undefined;
  };
  const readStored = async (): Promise<Stored> => {
    try {
      const row = await d.repo.get(d.settingKey);
      if (!row) return { kind: 'none' };
      const plain = d.token ? openSecret(row.value, d.token, d.settingKey) : null;
      return plain === null ? { kind: 'unreadable', at: row.updatedAt, by: row.updatedBy } : { kind: 'set', value: plain, at: row.updatedAt, by: row.updatedBy };
    } catch {
      return { kind: 'unreadable', at: 0, by: '' };
    }
  };
  return {
    async getKey() {
      // The EFFECTIVE key is validated here, whichever source it came from: an env value the admin route
      // never saw must not reach a request (too short to mask, or invalid in a header). An invalid env
      // value does not fall back to the stored one (env wins); it reads as "not configured".
      const e = envValue();
      if (e !== undefined) return isValidSecret(e) ? e : undefined;
      const s = await readStored();
      return s.kind === 'set' && isValidSecret(s.value) ? s.value : undefined;
    },
    async hasKey() {
      return envValue() !== undefined || (await readStored()).kind !== 'none';
    },
    async status() {
      const envSet = envValue() !== undefined;
      const s = await readStored();
      const uiStored = s.kind === 'none' ? 'none' : s.kind;
      const state: SecretState = envSet ? 'env' : s.kind === 'set' ? 'ui' : s.kind === 'unreadable' ? 'unreadable' : 'missing';
      return { state, envSet, uiStored, updatedAt: s.kind === 'none' ? null : s.at || null, updatedBy: s.kind === 'none' ? null : s.by || null };
    },
    async set(value, actor) {
      if (!d.token) return { ok: false, reason: 'unavailable' };
      const v = value.trim();
      if (!isValidSecret(v)) return { ok: false, reason: 'invalid' };
      await d.repo.set(d.settingKey, sealSecret(v, d.token, d.settingKey), actor, d.now());
      return { ok: true };
    },
    async clear(_actor) {
      await d.repo.delete(d.settingKey);
    },
  };
}
