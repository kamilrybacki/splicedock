import type { DockwatchRepository } from './contracts/outbound/dockwatch.js';
import type { DockwatchSourcesRepository, SourceStateRow, SourceVersionRow } from './contracts/outbound/dockwatch-sources.js';
import { FeedNotConfiguredError, RateLimitedError, type FeedProvider } from './contracts/outbound/dockwatch/provider.js';
import type { CustomSourceSummary, CustomSourcesPort, FeaturedSourceInfo } from './services/admin/adapters/fastify/web/types.js';
import { API_VERSION, parseSourceDefinition, type SourceDefinition } from './services/dockwatch-sources/definition.js';
import { FEATURED_SOURCES, activateFeatured, featuredSource } from './services/dockwatch-sources/featured.js';
import type { GuardedFetchText } from './services/dockwatch-sources/adapters/fetcher.js';
import { createCustomSourceProvider } from './services/dockwatch-sources/provider.js';
import { runDryRun, type DryRunDeps } from './services/dockwatch-sources/dry-run.js';
import { SandboxBrokenError } from './services/dockwatch-sources/processor-results.js';
import type { Finding } from './services/skills/base.js';
import type { CustomSourceRegistry, CustomSourceRegistryDeps } from './dockwatch-custom-sources.js';

interface CustomSourcesAdminDeps {
  readonly repo: DockwatchSourcesRepository;
  readonly dockwatch?: Pick<DockwatchRepository, 'currentSnapshot' | 'listIndicators' | 'countIndicatorsByKind'>;
  readonly fetchText: GuardedFetchText;
  readonly compile: CustomSourceRegistryDeps['compile'];
  /** Also offers `inspect(row)` (dry-run diagnostics); the real one in transpile.ts does. */
  readonly compileProcessor?: CustomSourceRegistryDeps['compileProcessor'] & DryRunDeps['compileProcessor'];
  readonly maxAgeMs: number;
  /** Whether the gateway fetches active sources (`mcp_guard.enabled`). */
  readonly polling: boolean;
  /** What the skills mention that is on a featured list, by path; undefined before they are compared. Absent: skills are not scanned. */
  readonly mentions?: () => ReadonlyMap<string, readonly Finding[]> | undefined;
  readonly now?: () => number;
  readonly onChanged: () => Promise<void>;
}

function readDefinition(row: SourceVersionRow | undefined): unknown {
  if (!row) return null;
  try {
    return JSON.parse(row.definitionJson) as unknown;
  } catch {
    return null;
  }
}

/** Why the TypeScript of a definition cannot be loaded; without this a source fails at every fetch. */
async function loadErrors(d: CustomSourcesAdminDeps, definition: SourceDefinition): Promise<string[]> {
  const errors: string[] = [];
  for (const [field, compile] of [['process', d.compileProcessor], ['classify', d.compile]] as const) {
    const source = definition[field]?.source;
    if (source === undefined || compile === undefined) continue;
    const compiled = await compile(source);
    if (compiled.ok) compiled.sandbox.dispose();
    else errors.push(`${field}.source: ${compiled.error}`);
  }
  return errors;
}

/** Texts that the gateway words itself, so they hold nothing that a server sent. */
const OWN_TEXT = /^(?:http \d{3}|timeout|redirect refused|response too large|blocked address|(?:signature|parser): [a-z ]+|(?:Processor|Classifier) failed to load)$/i;

/** Why a test failed, for the person who writes the definition. An agent does not get it: it tells which
 *  names and addresses exist in the gateway's network. */
function testReason(error: unknown): string | undefined {
  if (error instanceof FeedNotConfiguredError) return 'the key that fetch.secretRef names is not set';
  if (error instanceof RateLimitedError) return 'the server asks to wait (HTTP 429 or 503)';
  if (error instanceof SyntaxError) return 'the answer is not valid JSON';
  if (!(error instanceof Error)) return undefined;
  if (OWN_TEXT.test(error.message)) return error.message;
  const { code } = error as NodeJS.ErrnoException;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]+$/.test(code) ? `no connection (${code})` : undefined;
}

async function previewSource(d: CustomSourcesAdminDeps, definition: SourceDefinition) {
  const compiledProc = definition.process && d.compileProcessor ? await d.compileProcessor(definition.process.source) : undefined;
  if (compiledProc?.ok === false) throw new Error('Processor failed to load');
  const compiled = definition.classify ? await d.compile(definition.classify.source) : undefined;
  if (compiled?.ok === false) throw new Error('Classifier failed to load');
  const sandbox = compiled?.sandbox;
  const procSandbox = compiledProc?.sandbox;
  try {
    const provider = createCustomSourceProvider({
      definition,
      fetchText: d.fetchText,
      ...(sandbox ? { classify: sandbox.classify } : {}),
      ...(procSandbox ? { process: procSandbox.process } : {}),
    });
    const { indicators } = await provider.fetchFeed({ cursor: null });
    const labels: Record<string, number> = {};
    for (const { severity } of indicators) labels[severity] = (labels[severity] ?? 0) + 1;
    const sample = indicators.slice(0, 10).map(({ kind, severity }) => ({ kind, label: severity }));
    return { ok: true as const, indicators: indicators.length, labels, sample };
  } finally {
    sandbox?.dispose();
    procSandbox?.dispose();
  }
}

/** The text of the card, and what the skills mention that is on the list. */
function featuredInfo(d: CustomSourcesAdminDeps, id: string): FeaturedSourceInfo | undefined {
  const source = featuredSource(id);
  if (source === undefined) return undefined;
  const { about, note, homepage } = source;
  if (d.mentions === undefined) return { about, note, homepage };
  const found = d.mentions();
  const mentions = found && [...found].flatMap(([skill, findings]) => findings
    .filter(({ ruleId }) => ruleId === `listed:${id}`)
    .map(({ excerpt, severity }) => ({ skill, value: excerpt, label: severity === 'high' ? 'malicious' : 'suspicious' })))
    .sort((a, b) => a.label.localeCompare(b.label)); // malicious first: the card has room for a few
  return { about, note, homepage, mentions: mentions ?? null };
}

function sourceViews(d: CustomSourcesAdminDeps, now: () => number): Pick<CustomSourcesPort, 'list' | 'get'> {
  const countCache = new Map<string, number>();
  const indicatorCount = async (source: string, revision: number): Promise<number> => {
    const key = `${source}#${revision}`;
    const cached = countCache.get(key);
    if (cached !== undefined) return cached;
    const { dockwatch } = d;
    if (!dockwatch) return 0;
    let total: number;
    if (dockwatch.countIndicatorsByKind) {
      const byKind = await dockwatch.countIndicatorsByKind(source, revision);
      total = Object.values(byKind).reduce((a, n) => a + n, 0);
    } else {
      total = (await dockwatch.listIndicators(source, revision)).length;
    }
    countCache.set(key, total);
    return total;
  };

  const summary = async (state: SourceStateRow, latest: SourceVersionRow | undefined): Promise<CustomSourceSummary> => {
    const parsed = parseSourceDefinition(readDefinition(latest));
    const definition = parsed.ok ? parsed.value : undefined;
    const source = `custom:${state.id}`;
    const { dockwatch } = d;
    const snap = await dockwatch?.currentSnapshot(source);
    const indicators = snap ? await indicatorCount(source, snap.revision) : 0;
    const stale = !snap || now() - snap.publishedAt > (definition?.fetch.maxAgeMs ?? d.maxAgeMs);
    const featured = featuredInfo(d, state.id);
    return {
      id: state.id, name: definition?.title ?? state.id,
      activeVersion: state.activeVersion, latestVersion: latest?.version ?? 0,
      mode: state.mode, updatedAt: state.updatedAt,
      snapshot: { fetchedAt: snap?.publishedAt ?? null, indicators, stale },
      ...(featured ? { featured } : {}),
    };
  };

  /** A featured source that was never switched on, so the database does not know it yet. */
  const unused = ({ id, title }: SourceDefinition): CustomSourceSummary => ({
    id, name: title, activeVersion: null, latestVersion: 0, mode: 'audit', updatedAt: 0, featured: featuredInfo(d, id),
  });

  return {
    async list() {
      const states = await d.repo.listStates();
      const known = new Set(states.map(({ id }) => id));
      const saved = await Promise.all(states.map(async (state) => summary(state, (await d.repo.listVersions(state.id, 1))[0])));
      return [...saved, ...FEATURED_SOURCES.flatMap(({ definition }) => (known.has(definition.id) ? [] : [unused(definition)]))];
    },
    async get(id, version) {
      const state = await d.repo.getState(id);
      const featured = featuredSource(id);
      if (!state) {
        return featured && version === undefined
          ? { ...unused(featured.definition), versions: [], definitionVersion: 0, definition: featured.definition }
          : undefined;
      }
      const versions = await d.repo.listVersions(id, Number.MAX_SAFE_INTEGER);
      const latest = versions[0];
      const shown = version === undefined
        ? versions.find((v) => v.version === state.activeVersion) ?? latest
        : versions.find((v) => v.version === version);
      if (!shown) return undefined;
      return {
        ...await summary(state, latest),
        versions: versions.map((v) => ({ version: v.version, author: v.createdBy, createdAt: v.createdAt })),
        definitionVersion: shown.version,
        definition: readDefinition(shown),
      };
    },
  };
}

function sourceTemplate() {
  return {
    apiVersion: API_VERSION,
    id: 'example-feed',
    title: 'Example host feed',
    fetch: { url: 'https://example.org/feed.txt' },
    parser: { type: 'text' },
    mapping: { kind: 'host', value: '$' },
  };
}

export function createCustomSourcesPort(d: CustomSourcesAdminDeps): CustomSourcesPort {
  const now = d.now ?? Date.now;
  return {
    ...sourceViews(d, now),
    polling: d.polling,
    async save(definition, actor) {
      const parsed = parseSourceDefinition(definition);
      if (!parsed.ok) return parsed;
      const { id } = parsed.value;
      if (featuredSource(id)) return { ok: false, errors: [`id: ${id} is built in. Save your own version under another id.`] };
      const errors = await loadErrors(d, parsed.value);
      if (errors.length > 0) return { ok: false, errors };
      const version = await d.repo.saveVersion(id, JSON.stringify(parsed.value), actor, now());
      await d.onChanged();
      return { ok: true, id, version };
    },
    async activate(id, version, _actor) {
      if (!(await d.repo.getVersion(id, version))) return false;
      const changed = await d.repo.activate(id, version, now());
      if (changed) await d.onChanged();
      return changed;
    },
    async deactivate(id, _actor) {
      if (await d.repo.deactivate(id, now())) await d.onChanged();
    },
    async setFeatured(id, enabled, _actor) {
      const source = featuredSource(id);
      if (!source) return false;
      if (enabled) await activateFeatured(d.repo, source, now());
      else await d.repo.deactivate(id, now());
      await d.onChanged();
      return true;
    },
    async setMode(id, mode, _actor) {
      const changed = await d.repo.setMode(id, mode, now());
      if (changed) await d.onChanged();
      return changed;
    },
    async test(definition) {
      try {
        const parsed = parseSourceDefinition(definition);
        if (!parsed.ok) return { ok: false, error: 'Invalid source definition', details: parsed.errors };
        return await previewSource(d, parsed.value);
      } catch (error) {
        if (error instanceof SandboxBrokenError) return { ok: false, error: `Source test failed: ${error.message}` };
        const reason = testReason(error);
        return { ok: false, error: 'Source test failed', ...(reason ? { reason } : {}) };
      }
    },
    dryRun: input => runDryRun(input, {
      compile: d.compile,
      ...(d.compileProcessor ? { compileProcessor: d.compileProcessor } : {}),
    }),
    template: sourceTemplate,
  };
}

/** The registry is loaded at boot, before connecting it to the feed loop. */
export function connectCustomSourceFeeds(
  registry: Pick<CustomSourceRegistry, 'reconcile' | 'providers'>,
  builtIn: readonly FeedProvider[],
  applyProviders: (providers: readonly FeedProvider[]) => void,
  /** Started after sources or their modes changed, here or on another replica. */
  reassess: () => Promise<void> = async () => undefined,
): { onChanged: () => Promise<void>; stop: () => void } {
  const apply = () => applyProviders([...builtIn, ...registry.providers()]);
  apply();
  let stopped = false;
  let pending: Promise<void> | undefined;
  const reconcile = (force: boolean): Promise<void> => {
    const run = async () => {
      if (stopped) return;
      const { changed } = await registry.reconcile();
      if (stopped) return;
      if (force || changed) apply();
      // Not awaited: it connects to every upstream, and a slow one would hold up the admin
      // request. Until it is done, a call that meets an admission with older evidence has that
      // one upstream checked again first.
      if (changed) void reassess().catch(() => undefined);
    };
    const next = pending ? pending.then(run, run) : run();
    const completion = next.finally(() => {
      if (pending === completion) pending = undefined;
    });
    pending = completion;
    return completion;
  };
  const timer = setInterval(() => {
    if (!pending) void reconcile(false).catch(() => undefined);
  }, 30_000).unref();
  return {
    onChanged: () => reconcile(true),
    stop: () => { stopped = true; clearInterval(timer); },
  };
}
