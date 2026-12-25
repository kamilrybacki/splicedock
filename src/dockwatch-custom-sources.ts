// Composition helpers for custom Dockwatch sources (ADR 0018): turn validated,
// versioned definitions stored in the database into ordinary FeedProviders.

import type { FeedProvider } from './contracts/outbound/dockwatch/provider.js';
import type { DockwatchSourcesRepository, SourceMode, SourceStateRow } from './contracts/outbound/dockwatch-sources.js';
import { parseSourceDefinition, type Label, type SourceDefinition } from './services/dockwatch-sources/definition.js';
import { createCustomSourceProvider, type FetchSpec, type OsintCandidate } from './services/dockwatch-sources/provider.js';

export interface CustomSourceRegistryDeps {
  /** Persistence port for definitions and their activation state. */
  readonly repo: DockwatchSourcesRepository;
  /** SSRF-guarded host fetcher; injected so this file never touches the network. */
  readonly fetchText: (spec: FetchSpec, signal?: AbortSignal) => Promise<string>;
  /** Type-strip and build a sandbox for a classifier; injected (real one wired in main.ts). */
  readonly compile: (tsSource: string) => Promise<
    | { readonly ok: true; readonly sandbox: { classify(record: unknown): Label; dispose(): void } }
    | { readonly ok: false; readonly error: string }
  >;
  /** Type-strip and build a sandbox for an OSINT contract processor `process(row) => OsintCandidate[]`. */
  readonly compileProcessor?: (tsSource: string) => Promise<
    | { readonly ok: true; readonly sandbox: { process(row: unknown): readonly OsintCandidate[]; dispose(): void } }
    | { readonly ok: false; readonly error: string }
  >;
  /** Ids and fixed reasons only; never called with definition content or for repo errors. */
  readonly onIssue?: (id: string, reason: 'invalid-definition' | 'load-failed') => void;
}

export interface CustomSourceRegistry {
  /** Re-read the rows and converge the provider set. Idempotent; never throws. */
  reconcile(): Promise<{ changed: boolean }>;
  /** Stable object identity while an (id, version) pair is unchanged. */
  providers(): readonly FeedProvider[];
  /** `custom:<id>` of the sources this replica can fetch. */
  sources(): readonly string[];
  /**
   * `custom:<id>` and mode of the active sources, read from the database at every call. An
   * admission is bound to them, so replicas that remembered them would reject each other's
   * admissions after a change. The last reconcile answers when the database cannot be read.
   */
  active(): Promise<ReadonlyMap<string, SourceMode>>;
  /** The definition's fetch interval, when a provider exists for the source. */
  intervalOf(source: string): number | undefined;
  /** The definition's maximum age of a list, when a provider exists for the source. */
  maxAgeOf(source: string): number | undefined;
}

const PREFIX = 'custom:';

const activeOf = (states: readonly SourceStateRow[]): ReadonlyMap<string, SourceMode> =>
  new Map(states.filter((state) => state.activeVersion !== null).map((state) => [`${PREFIX}${state.id}`, state.mode]));

function parseDefinition(json: string): SourceDefinition | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  const parsed = parseSourceDefinition(raw);
  return parsed.ok ? parsed.value : null;
}

export function createCustomSourceRegistry(d: CustomSourceRegistryDeps): CustomSourceRegistry {
  const providers = new Map<string, FeedProvider>();
  const identities = new Map<string, number>();
  const timings = new Map<string, { readonly intervalMs: number; readonly maxAgeMs: number }>();
  /** The active sources as of the last reconcile. */
  let known: ReadonlyMap<string, SourceMode> = new Map();

  const build = (source: string, definition: SourceDefinition, version: number): FeedProvider => {
    const options = {
      definition: String(version),
      ...(definition.fetch.maxVanishFraction !== undefined ? { maxVanishFraction: definition.fetch.maxVanishFraction } : {}),
    };
    const processSource = definition.process?.source;
    if (processSource !== undefined && d.compileProcessor !== undefined) {
      const compileProc = d.compileProcessor;
      return {
        source,
        ...options,
        async fetchFeed(req) {
          const compiled = await compileProc(processSource);
          if (!compiled.ok) throw new Error('processor failed to load');
          try {
            const inner = createCustomSourceProvider({ definition, fetchText: d.fetchText, process: compiled.sandbox.process });
            return await inner.fetchFeed(req);
          } finally {
            compiled.sandbox.dispose();
          }
        },
      };
    }
    const classifySource = definition.classify?.source;
    if (classifySource === undefined) {
      const inner = createCustomSourceProvider({ definition, fetchText: d.fetchText });
      return { source, ...options, fetchFeed: (req) => inner.fetchFeed(req) };
    }
    return {
      source,
      ...options,
      async fetchFeed(req) {
        // One sandbox per fetch: its budget is total, so it must not be reused across runs.
        const compiled = await d.compile(classifySource);
        if (!compiled.ok) throw new Error('classifier failed to load');
        try {
          const inner = createCustomSourceProvider({ definition, fetchText: d.fetchText, classify: compiled.sandbox.classify });
          return await inner.fetchFeed(req);
        } finally {
          compiled.sandbox.dispose();
        }
      },
    };
  };

  const reconcile = async (): Promise<{ changed: boolean }> => {
    let states;
    try {
      states = await d.repo.listStates();
    } catch {
      return { changed: false }; // repo error: keep the previous state
    }
    const previous = known;
    known = activeOf(states);
    let changed = [...previous.keys()].some((source) => !known.has(source));
    for (const state of states) {
      if (state.activeVersion === null) continue;
      const source = `${PREFIX}${state.id}`;
      if (previous.get(source) !== state.mode) changed = true;
      if (identities.get(source) === state.activeVersion) continue;
      const row = await d.repo.getVersion(state.id, state.activeVersion).catch(() => undefined);
      if (row === undefined || row === null) continue; // repo error / no row: keep the previous provider
      const definition = parseDefinition(row.definitionJson);
      if (definition === null) {
        d.onIssue?.(state.id, 'invalid-definition');
        continue; // rollback safety: keep the last good provider
      }
      providers.set(source, build(source, definition, state.activeVersion));
      identities.set(source, state.activeVersion);
      timings.set(source, definition.fetch);
      changed = true;
    }
    for (const source of [...providers.keys()]) {
      if (known.has(source)) continue;
      providers.delete(source);
      identities.delete(source);
      timings.delete(source);
    }
    return { changed };
  };

  return {
    reconcile,
    providers: () => [...providers.values()],
    sources: () => [...providers.keys()],
    active: async () => {
      try {
        return activeOf(await d.repo.listStates());
      } catch {
        return known;
      }
    },
    intervalOf: (source) => timings.get(source)?.intervalMs,
    maxAgeOf: (source) => timings.get(source)?.maxAgeMs,
  };
}

export interface ConfiguredCustomSource {
  readonly definition: SourceDefinition;
  readonly mode: SourceMode;
  readonly active: boolean;
}

/**
 * Seed deployment-configured custom sources once when absent from the DB.
 * Existing rows are left untouched so operator UI edits (newer versions, mode
 * promotions, deactivation) survive pod restarts.
 */
export async function seedConfiguredCustomSources(
  repo: DockwatchSourcesRepository,
  configured: readonly ConfiguredCustomSource[],
  now: () => number = Date.now,
): Promise<number> {
  let seeded = 0;
  for (const entry of configured) {
    const id = entry.definition.id;
    const existing = await repo.getState(id);
    if (existing !== null) continue;
    const ts = now();
    const version = await repo.saveVersion(id, JSON.stringify(entry.definition), 'config', ts);
    if (entry.active) await repo.activate(id, version, ts);
    if (entry.mode !== 'audit') await repo.setMode(id, entry.mode, ts);
    seeded += 1;
  }
  return seeded;
}
