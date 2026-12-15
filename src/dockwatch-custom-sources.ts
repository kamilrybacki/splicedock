// Composition helpers for custom Dockwatch sources (ADR 0018): turn validated,
// versioned definitions stored in the database into ordinary FeedProviders.

import type { FeedProvider } from './contracts/outbound/dockwatch/provider.js';
import type { DockwatchSourcesRepository, SourceMode } from './contracts/outbound/dockwatch-sources.js';
import { parseSourceDefinition, type Label, type SourceDefinition } from './services/dockwatch-sources/definition.js';
import { createCustomSourceProvider, type FetchSpec } from './services/dockwatch-sources/provider.js';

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
  /** Ids and fixed reasons only; never called with definition content or for repo errors. */
  readonly onIssue?: (id: string, reason: 'invalid-definition' | 'load-failed') => void;
}

export interface CustomSourceRegistry {
  /** Re-read the rows and converge the provider set. Idempotent; never throws. */
  reconcile(): Promise<{ changed: boolean }>;
  /** Stable object identity while an (id, version) pair is unchanged. */
  providers(): readonly FeedProvider[];
  /** `custom:<id>` of the active sources. */
  sources(): readonly string[];
  /** Mode from the last reconcile. */
  modeOf(source: string): SourceMode | undefined;
  /** The definition's fetch interval, when a provider exists for the source. */
  intervalOf(source: string): number | undefined;
}

const PREFIX = 'custom:';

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
  const modes = new Map<string, SourceMode>();
  const intervals = new Map<string, number>();

  const build = (source: string, definition: SourceDefinition): FeedProvider => {
    const classifySource = definition.classify?.source;
    if (classifySource === undefined) {
      const inner = createCustomSourceProvider({ definition, fetchText: d.fetchText });
      return { source, fetchFeed: (req) => inner.fetchFeed(req) };
    }
    return {
      source,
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
    let changed = false;
    const present = new Set<string>();
    for (const state of states) {
      if (state.activeVersion === null) continue;
      const source = `${PREFIX}${state.id}`;
      present.add(source);
      const previousMode = modes.get(source);
      modes.set(source, state.mode);
      if (previousMode !== state.mode) changed = true;
      if (identities.get(source) === state.activeVersion) continue;
      const row = await d.repo.getVersion(state.id, state.activeVersion).catch(() => undefined);
      if (row === undefined || row === null) continue; // repo error / no row: keep the previous provider
      const definition = parseDefinition(row.definitionJson);
      if (definition === null) {
        d.onIssue?.(state.id, 'invalid-definition');
        continue; // rollback safety: keep the last good provider
      }
      providers.set(source, build(source, definition));
      identities.set(source, state.activeVersion);
      intervals.set(source, definition.fetch.intervalMs);
      changed = true;
    }
    for (const source of [...providers.keys()]) {
      if (present.has(source)) continue;
      providers.delete(source);
      identities.delete(source);
      modes.delete(source);
      intervals.delete(source);
      changed = true;
    }
    return { changed };
  };

  return {
    reconcile,
    providers: () => [...providers.values()],
    sources: () => [...providers.keys()],
    modeOf: (source) => modes.get(source),
    intervalOf: (source) => intervals.get(source),
  };
}
