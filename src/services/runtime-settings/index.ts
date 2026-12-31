// Runtime feature toggles: a fixed registry of switches an operator may flip from
// the admin UI without a redeploy. Values persist in the database; reads go through
// a short TTL cache, so sibling replicas converge also when a message about the change is lost.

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
/** On = enforce. Off = audit-only: would-be denies and holds are logged but admitted. */
export const DOCKWATCH_BLOCKING = 'dockwatch.blocking';
/** Runtime kill switch for the whole MCP guard (only effective when the guard was enabled in config). */
export const MCP_GUARD = 'mcp_guard.enabled';
/** On = enforce. Off = audit-only for admission: a new or changed manifest is flagged for review but stays available. */
export const MCP_GUARD_BLOCKING = 'mcp_guard.blocking';
/** ADR 0021. On = a secret in a result is masked. Off = the whole result is blocked. */
export const MCP_GUARD_MASKING = 'mcp_guard.masking';
/** ADR 0024. On = a call that changes something waits for a person after text from outside. Off = it is only counted. */
export const MCP_GUARD_HOLD_CHANGES = 'mcp_guard.hold_changes';

/** ADR 0019: ranked skill descriptions in `instructions` and related-skill pointers in tool descriptions. */
export const SKILLS_DISCOVERY_HINTS = 'skills.discoveryHints';

const FEED_PREFIX = 'dockwatch.feed.';
/** Path-safe toggle key for one OSINT feed source (e.g. `certpl:domains` → `dockwatch.feed.certpl_domains`). */
export const feedFeatureKey = (source: string): string => FEED_PREFIX + source.replace(/[^a-zA-Z0-9]+/g, '_');
export const isFeedFeatureKey = (key: string): boolean => key.startsWith(FEED_PREFIX);

/** One switch per configured feed source; off drops the source from the required set and stops fetching it. */
export function feedFeatures(sources: readonly string[]): readonly FeatureDef[] {
  return sources.map((source) => ({
    key: feedFeatureKey(source),
    label: `Feed: ${source}`,
    description: `Fetch ${source} and require it as an indicator source.`,
    warning: `Off = ${source} is no longer fetched or consulted. If it was the last active source, ALL remote MCP proxies are held (fail-closed).`,
    defaultEnabled: true,
  }));
}

export const FEATURES: readonly FeatureDef[] = [
  {
    key: DOCKWATCH_ENFORCEMENT,
    label: 'Dockwatch enforcement',
    description: 'Hold remote MCP proxies until threat feeds are current, and deny known-bad hosts.',
    warning: 'Off = fail-open: the hosts of MCP upstreams and your skills are not compared with threat sources. The other MCP guard checks stay on.',
    defaultEnabled: true,
  },
  {
    key: DOCKWATCH_FEEDS,
    label: 'Dockwatch feed refresh',
    description: 'Fetch the configured OSINT feeds on a timer and publish new snapshots.',
    warning: 'Off = snapshots go stale. With enforcement on and a built-in feed configured, ALL remote MCP proxies are held (fail-closed) once the feed exceeds its max age.',
    defaultEnabled: true,
  },
  {
    key: DOCKWATCH_BLOCKING,
    label: 'Dockwatch blocking',
    description: 'Enforce indicator verdicts. Off = audit-only: a match is logged and no longer holds or denies an upstream or a skill.',
    warning: 'Off = audit-only: known-bad hosts are logged, NOT blocked.',
    defaultEnabled: true,
  },
  {
    key: MCP_GUARD_BLOCKING,
    label: 'MCP guard blocking',
    description: 'Hold or deny MCP upstreams automatically. Off = audit-only: a new or changed manifest, or a failed check, is recorded and flagged for review but the upstream stays available.',
    warning: 'Off = audit-only: upstreams that would be held or denied — including by a critical finding or a Dockwatch indicator — are admitted anyway and only warned about (pending review in Approvals). Re-enabling holds or denies upstreams with a finding again, but not clean ones that were admitted while off. An explicit operator rejection is still enforced.',
    defaultEnabled: true,
  },
  {
    key: MCP_GUARD_MASKING,
    label: 'MCP guard masking',
    description: 'Mask secrets in the results of MCP servers with a placeholder such as [secret-1a2b] and pass on the rest. A call that sends such a placeholder back is blocked.',
    warning: 'Off = a result with a secret in one of six known formats is blocked as a whole, and every other secret reaches the agent.',
    defaultEnabled: true,
  },
  {
    key: MCP_GUARD_HOLD_CHANGES,
    label: 'Hold changes after text from outside',
    description: 'For an hour after an agent got text that others have written, such as a mail, a web page or an issue, each of its calls that changes something waits for a person. Confirm the lists under Protections first: a tool of an MCP server that nobody has confirmed counts as a change.',
    warning: 'Off = such calls run at once and are only counted. The Guard page shows which ones would have waited.',
    defaultEnabled: false,
  },
  {
    key: MCP_GUARD,
    label: 'MCP guard (all protection)',
    description: 'Master switch for admission and call-time checks on every MCP upstream.',
    warning: 'Off = ALL MCP guard protection is disabled: no admission checks, no call checks, no result inspection.',
    defaultEnabled: true,
  },
  {
    key: SKILLS_DISCOVERY_HINTS,
    label: 'Skill discovery hints',
    description: 'Show ranked skill descriptions in the connection instructions and a "Related skills" line on linked tools. Only skills from an operator feed it, not imported, learned or upstream ones.',
    warning: 'Off = clients get the plain list of skill names and unchanged tool descriptions.',
    defaultEnabled: false,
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
  /** Read the switches from the database again: another replica changed one. */
  invalidate(): void;
}

export interface RuntimeFlagsDeps {
  readonly repo: RuntimeSettingsRepository;
  readonly now?: () => number;
  readonly ttlMs?: number;
  /** Registry additions that are only known at runtime (e.g. one switch per configured feed). */
  readonly extraFeatures?: readonly FeatureDef[];
  /** Fired after a successful write (e.g. to re-assess admissions). Errors are swallowed. */
  readonly onChange?: (key: string, enabled: boolean) => Promise<unknown> | void;
}

interface Cached { readonly enabled: boolean; readonly updatedAt: number | null; readonly updatedBy: string | null; readonly at: number }

export function createRuntimeFlags(d: RuntimeFlagsDeps): RuntimeFlags {
  const now = d.now ?? Date.now;
  const ttl = d.ttlMs ?? 2000;
  const all = [...FEATURES, ...(d.extraFeatures ?? [])];
  const defs = new Map(all.map((f) => [f.key, f]));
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
      return Promise.all(all.map(async (def) => ({ ...def, ...pick(await load(def)) })));
    },
    async set(key, enabled, actor) {
      if (!defs.has(key)) return { ok: false, reason: 'unknown' };
      const t = now();
      await d.repo.set(key, enabled ? 'on' : 'off', actor, t);
      cache.set(key, { enabled, updatedAt: t, updatedBy: actor, at: t });
      try { await d.onChange?.(key, enabled); } catch { /* best effort: the TTL reconciles */ }
      return { ok: true, enabled };
    },
    invalidate() {
      // Expired, not deleted: the last value still answers when the database cannot be read.
      for (const [key, hit] of cache) cache.set(key, { ...hit, at: Number.NEGATIVE_INFINITY });
    },
  };
}

const pick = (c: Cached) => ({ enabled: c.enabled, updatedAt: c.updatedAt, updatedBy: c.updatedBy });
