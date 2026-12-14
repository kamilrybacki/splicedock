// Runtime feature toggles: a fixed registry of switches an operator may flip from
// the admin UI without a redeploy. Values persist in the database; reads go through
// a short TTL cache so sibling replicas converge without an invalidation bus.

import type { RuntimeSettingsRepository } from '../../contracts/outbound/runtime-settings.js';

export interface FeatureDef {
  readonly key: string;
  readonly label: string;
  readonly description: string;
  /** Shown next to the switch; says what turning it OFF costs. */
  readonly warning: string;
  readonly defaultEnabled: boolean;
}

export const DOCKWATCH_ENFORCEMENT = 'dockwatch.enforcement';
export const DOCKWATCH_FEEDS = 'dockwatch.feeds';

export const FEATURES: readonly FeatureDef[] = [
  {
    key: DOCKWATCH_ENFORCEMENT,
    label: 'Dockwatch enforcement',
    description: 'Hold remote MCP proxies until threat feeds are current, and deny known-bad hosts and packages.',
    warning: 'Off = fail-open: remote MCP proxies are admitted without indicator checks.',
    defaultEnabled: true,
  },
  {
    key: DOCKWATCH_FEEDS,
    label: 'Dockwatch feed refresh',
    description: 'Fetch the configured OSINT feeds on a timer and publish new snapshots.',
    warning: 'Off = snapshots go stale; with enforcement on, ALL remote MCP proxies are held (fail-closed) once sources exceed their max age.',
    defaultEnabled: true,
  },
];

export interface FeatureState extends FeatureDef {
  readonly enabled: boolean;
  readonly updatedAt: number | null;
  readonly updatedBy: string | null;
}

export type SetResult = { readonly ok: true; readonly enabled: boolean } | { readonly ok: false; readonly reason: 'unknown' };

export interface RuntimeFlags {
  isEnabled(key: string): Promise<boolean>;
  list(): Promise<readonly FeatureState[]>;
  set(key: string, enabled: boolean, actor: string): Promise<SetResult>;
}

export interface RuntimeFlagsDeps {
  readonly repo: RuntimeSettingsRepository;
  readonly now?: () => number;
  readonly ttlMs?: number;
  /** Fired after a successful write (e.g. to re-assess admissions). Errors are swallowed. */
  readonly onChange?: (key: string, enabled: boolean) => Promise<unknown> | void;
}

interface Cached { readonly enabled: boolean; readonly updatedAt: number | null; readonly updatedBy: string | null; readonly at: number }

export function createRuntimeFlags(d: RuntimeFlagsDeps): RuntimeFlags {
  const now = d.now ?? Date.now;
  const ttl = d.ttlMs ?? 2000;
  const defs = new Map(FEATURES.map((f) => [f.key, f]));
  const cache = new Map<string, Cached>();

  const load = async (def: FeatureDef): Promise<Cached> => {
    const hit = cache.get(def.key);
    if (hit && now() - hit.at < ttl) return hit;
    try {
      const row = await d.repo.get(def.key);
      const next: Cached = row
        ? { enabled: row.value === 'on', updatedAt: row.updatedAt, updatedBy: row.updatedBy, at: now() }
        : { enabled: def.defaultEnabled, updatedAt: null, updatedBy: null, at: now() };
      cache.set(def.key, next);
      return next;
    } catch {
      // Unreadable store: keep the last known value, else the safe default. Never throw into the guard.
      return hit ?? { enabled: def.defaultEnabled, updatedAt: null, updatedBy: null, at: now() - ttl };
    }
  };

  return {
    async isEnabled(key) {
      const def = defs.get(key);
      return def ? (await load(def)).enabled : false;
    },
    async list() {
      return Promise.all(FEATURES.map(async (def) => ({ ...def, ...pick(await load(def)) })));
    },
    async set(key, enabled, actor) {
      if (!defs.has(key)) return { ok: false, reason: 'unknown' };
      const t = now();
      await d.repo.set(key, enabled ? 'on' : 'off', actor, t);
      cache.set(key, { enabled, updatedAt: t, updatedBy: actor, at: t });
      try { await d.onChange?.(key, enabled); } catch { /* best effort: the TTL reconciles */ }
      return { ok: true, enabled };
    },
  };
}

const pick = (c: Cached) => ({ enabled: c.enabled, updatedAt: c.updatedAt, updatedBy: c.updatedBy });
