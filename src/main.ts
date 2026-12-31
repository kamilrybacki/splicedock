import { createMcpJudgeCache } from './services/database/adapters/mcp-judge-cache.js';
import { randomUUID } from 'node:crypto';
import { createAdmissionService } from './services/mcp-guard/admission.js';
import { buildDefaultPlan } from './services/mcp-guard/defaults.js';
import { enforcementOf, type IndicatorMatch } from './services/mcp-guard/indicator-match.js';
import { createMcpPolicyProvider } from './services/mcp-guard/policy/index.js';
import { createCodeModePolicyProvider } from './services/code-mode/judge-policy.js';
import { createCodeModeJudgeResolver } from './code-mode-judge-resolver.js';
import { createMcpManifestJudge } from './create-mcp-manifest-judge.js';
import { createDockwatchPolicyPorts } from './dockwatch-policy-ports.js';
import { createReplayProjectionStore } from './services/database/adapters/replay-projection-store.js';
import { createBoundedReassess } from './services/mcp-guard/reassess.js';
import { createCallGuard } from './services/mcp-guard/call-guard.js';
import { createPatternSecretMatcher } from './services/mcp-guard/secret-patterns.js';
import { createGuardHooks } from './create-guard-hooks.js';
import { createOutsideText } from './create-outside-text.js';
import { createReviewService } from './services/mcp-guard/review.js';
import { createReviewApprovals, startProposalSweep, type ReviewApprovals } from './services/mcp-guard/review-approvals.js';
import type { McpReviewPort } from './services/admin/adapters/fastify/routes/mcp-reviews.js';
import { gateIndicatorHooks } from './dockwatch-gate.js';
import { createRuntimeFlags, DOCKWATCH_BLOCKING, DOCKWATCH_ENFORCEMENT, DOCKWATCH_FEEDS, MCP_GUARD, MCP_GUARD_BLOCKING, MCP_GUARD_HOLD_CHANGES, MCP_GUARD_MASKING, SKILLS_DISCOVERY_HINTS, feedFeatureKey, feedFeatures, isFeedFeatureKey, type RuntimeFlags } from './services/runtime-settings/index.js';
import { createRuntimeSettingsStore } from './services/database/adapters/runtime-settings-store.js';
import { createSourceRequirements } from './dockwatch-sources.js';
import { createFeatureSecretsPort } from './dockwatch-secrets-port.js';
import { createSkillsJudgeResolver } from './skills-judge-resolver.js';
import { createSecretStore, SKILLS_JUDGE_SECRET_KEY, URLHAUS_SECRET_KEY } from './services/runtime-settings/secrets.js';
import { createScanPolicyProvider, createScanPolicyStore, rulesSourceFrom } from './services/skills/scan-policy/provider.js';
import { createScanPolicyPort } from './scan-policy-port.js';
import { createDockwatchStore } from './services/database/adapters/dockwatch-store.js';
import { createDockwatchSourcesStore } from './services/database/adapters/dockwatch-sources-store.js';
import { createCustomSourceRegistry, seedConfiguredCustomSources } from './dockwatch-custom-sources.js';
import { connectCustomSourceFeeds, createCustomSourcesPort } from './dockwatch-sources-admin.js';
import { createGuardedFetchText } from './services/dockwatch-sources/adapters/fetcher.js';
import { compileClassifier, compileProcessor } from './services/dockwatch-sources/adapters/transpile.js';
import { mergeStarterPackSources } from './services/dockwatch-sources/starter-pack.js';
import { updateFeatured } from './services/dockwatch-sources/featured.js';
import { createSkillThreatLists, watchSkillThreatLists } from './skill-threat-lists.js';
import { buildDockwatchEvents } from './dockwatch-events.js';
import { createMcpGuardStore } from './services/database/adapters/mcp-guard-store.js';
import { once } from 'node:events';
import { hostname } from 'node:os';
import { loadConfig } from './config-file.js';
import { logger, setLogFormat, setLogLevel, setLogSink } from './common/logger.js';
import { given } from './common/env.js';
import { answerTo } from './command-line.js';
import { envWarnings } from './env-check.js';
import { logFormatFromEnv, logLevelFromEnv } from './env-config.js';
import { resolveOtlpSettings, startTracing } from './telemetry.js';
import { stdoutLogSink } from './stdout-log-sink.js';
import { resolveDbTarget } from './services/database/adapters/target.js';
import { SplicedockStore } from './services/database/adapters/store.js';
import { credentialAdapters } from './services/secrets/adapters/index.js';
import { configureSecretGuard } from './services/secrets/adapters/vault/guard.js';
import { createCredentialBroker } from './services/secrets/broker.js';
import type { CredentialBroker } from './services/secrets/base.js';
import { setLifecycleMetrics } from './services/authentication/lifecycle/events.js';
import { startTokenSweep } from './services/authentication/lifecycle/tokens.js';
import { createPrometheusMetrics } from './services/metrics/adapters/prometheus/index.js';
import { originOf, ToolRegistry } from './services/tools/registry.js';
import { ToolService } from './services/tools/base.js';
import { ToolRefreshService } from './services/tools/refresh.js';
import { loadRuntimeTools } from './services/tools/runtime/loader.js';
import { configurePassthrough, invalidatePolicyForTool } from './services/tools/adapters/cli/passthrough.js';
import { ProfileRegistry } from './services/profiles/registry.js';
import { ProfileService } from './services/profiles/base.js';
import { loadRuntimeProfiles, seedProfilesFromConfig } from './services/profiles/runtime/loader.js';
import { stripLegacyProfileCredentials } from './services/profiles/runtime/strip-legacy-credentials.js';
import { yamlManifestCodec } from './services/profiles/adapters/yaml.js';
import { McpProxyDriver, usesMintedCredential } from './services/upstreams/adapters/mcp/driver.js';
import { createDiscoveryDriver } from './services/upstreams/adapters/mcp/discovery-driver.js';
import { createUpstreamSkillClient } from './services/upstreams/adapters/mcp/skills.js';
import { PodResolver } from './services/upstreams/adapters/dns/pods.js';
import { McpUpstreamManager } from './services/upstreams/base.js';
import { selectSkillUpstreams, parseFindings, SkillReviewCoordinator } from './services/skills/base.js';
import { createSkillObserver } from './services/skills/observability.js';
import { SkillUsageRecorder } from './services/skills/usage.js';
import { repositorySkillReviewStore } from './services/skills/adapters/repository/store.js';
import type { McpProxyToolConfig } from './config/types.js';
import { AuditBuffer } from './services/audit/base.js';
import { ToolMetrics } from './services/metrics/base.js';
import { PolicyStore } from './services/policy/base.js';
import type { FeatureTogglesPort } from './services/admin/adapters/fastify/web/types.js';
import { createAdminServer } from './services/admin/adapters/fastify/server.js';
import { createConfigReloader } from './services/admin/config-reload.js';
import { setApprovalWaitHandler } from './services/mcp/adapters/express/server.js';
import { createApprovals } from './create-approvals.js';
import { adminListenOptions, mcpListenOptions, warnIfProfileTokenOptional } from './bind-config.js';
import { createCacheSync } from './create-cache-sync.js';
import { createSkillsCatalog } from './create-skills-catalog.js';
import { createSkillsUpload } from './create-skills-upload.js';
import { createSkillsContents } from './create-skills-contents.js';
import { createSkillsWithdraw } from './create-skills-withdraw.js';
import { createSkillsLearn } from './create-skills-learn.js';
import { registerSkillLearnTool } from './services/mcp/adapters/express/tools/skill-learn-builtin.js';
import { registerDockwatchBuiltinTools } from './services/mcp/adapters/express/tools/dockwatch-builtin.js';
import { registerToolAuthoringBuiltinTools } from './services/mcp/adapters/express/tools/tool-authoring-builtin.js';
import { createAdmissionSlot, createArgsGuardSlot, createCodeModeGateSlot, createTraceReviewSlot, createRuntimeCodeModeHooks, createToolArgsGuard, createToolCallObserver, createToolCallObserverSlot, createToolHooks } from './create-hooks.js';
import { createSkillSemanticReview } from './create-skill-judge.js';
import { createDiscoveryHints } from './services/skills/hints/wire.js';
import { buildSkillRegistry, createMcpServer, installSkillsBuiltinTools, type SkillUpstream } from './create-mcp.js';
import { createBreaker } from './create-observers.js';
import { builtinCliProfiles } from './builtin-backends.js';
import { createAccessPolicyValidator, createFilePolicySource, type PolicyDefaultsRef } from './services/policy/access.js';
import { proxyConfigsOf, registerFileTools, resolveAvailablePassthroughs } from './create-tools.js';
import type { DockwatchStatusPort } from './services/admin/adapters/fastify/routes/dockwatch.js';
import { buildDockwatchStatusPort, buildFeedProviders, startFeedLoop } from './dockwatch-feeds.js';
import { closeAdminServer, drainTimeoutMs, registerShutdown } from './shutdown.js';

const CONFIG_PATH = given(process.env['SPLICEDOCK_CONFIG']) ?? '/etc/splicedock/splicedock.yaml';
const REPROBE_DEBOUNCE_MS = 60_000;
/** Longest a call waits for its upstream to be re-assessed against a newer evidence revision. */
const REASSESS_TIMEOUT_MS = 10_000;
/** How often pending MCP reviews are (re)proposed in the Approvals queue. */
const MCP_PROPOSAL_SWEEP_MS = 60_000;

setLogSink(stdoutLogSink);
if (logLevelFromEnv(process.env)) setLogLevel(logLevelFromEnv(process.env) ?? 'info');
if (logFormatFromEnv(process.env)) setLogFormat(logFormatFromEnv(process.env) ?? 'json');

type Config = ReturnType<typeof loadConfig>;

interface Registries {
  readonly metrics: ReturnType<typeof createPrometheusMetrics>;
  readonly availablePassthroughs: Awaited<ReturnType<typeof resolveAvailablePassthroughs>>;
  readonly toolRegistry: ToolRegistry;
  readonly profileRegistry: ProfileRegistry;
  readonly toolService: ToolService;
  readonly profileService: ProfileService;
  readonly credentials: CredentialBroker;
}

function loadRuntimeConfig(): Config {
  const config = loadConfig(CONFIG_PATH);
  if (config.server.consent.enabled && (!config.server.consent.rp_id || !config.server.consent.origin)) {
    throw new Error('strong consent requires configured rp_id and HTTPS origin; configure before startup or explicitly disable consent');
  }
  return config;
}

/** Secrets, metrics and tool/profile registries. */
async function buildRegistries(config: Config): Promise<Registries> {
  configureSecretGuard(config.server.vault);
  const credentials = createCredentialBroker({ providers: config.credential_providers, storage: config.credential_storage }, credentialAdapters);
  const metrics = createPrometheusMetrics();
  setLifecycleMetrics(metrics);

  const availablePassthroughs = await resolveAvailablePassthroughs(config.tools);
  const toolRegistry = new ToolRegistry();
  const profileRegistry = new ProfileRegistry();
  const toolService = new ToolService(toolRegistry);
  const profileService = new ProfileService(profileRegistry, toolRegistry, {
    import: config.skills.enabled && config.skills.import.dir !== undefined,
    learn: config.skills.enabled && config.skills.learn.dir !== undefined,
  });

  return { metrics, availablePassthroughs, toolRegistry, profileRegistry, toolService, profileService, credentials };
}

/** Upstream discovery: start the first check and the refresh loop, register file tools. */
function discoverUpstreams(config: Config, reg: Registries) {
  const { toolRegistry, toolService, metrics, availablePassthroughs } = reg;
  const proxyConfigs = proxyConfigsOf(config.tools);
  const podResolver = new PodResolver();
  // Bound to the real service once the store opens; fails closed until then when enabled.
  const admissionSlot = createAdmissionSlot(config.mcp_guard.enabled);
  // Always built (even with zero YAML upstreams) so runtime upstreams added via the
  // admin API/wizard are discovered and refreshed. proxyConfigs is shared with the
  // MCP server and mutated by McpUpstreamManager.
  const refreshService = new ToolRefreshService(
    proxyConfigs, toolRegistry, podResolver, metrics, logger,
    proxyConfigs.length > 0 ? Math.min(...proxyConfigs.map(c => c.refresh_interval_ms)) : 600_000,
    cfg => createDiscoveryDriver(cfg, reg.credentials, admissionSlot.service),
  );
  // With MCP Guard nothing can be admitted before the store is open; openPersistence checks then.
  const firstCheck = config.mcp_guard.enabled ? undefined : refreshService.probeOnce();
  refreshService.start();
  registerFileTools(config.tools, toolService, toolRegistry, availablePassthroughs);
  return { proxyConfigs, podResolver, refreshService, admissionSlot, firstCheck };
}

type Upstream = ReturnType<typeof discoverUpstreams>;

interface SkillUpstreamWiring {
  readonly upstreams: SkillUpstream[];
  readonly drivers: McpProxyDriver[];
}

/**
 * Build one skill client per opted-in upstream. Skills are read without a
 * caller, so a minted-credential upstream is probed unauthenticated (as the
 * discovery refresh does) rather than pretending to be the empty profile. The
 * drivers stay open for the registry's lifetime and are closed at shutdown.
 */
function buildSkillUpstreams(
  config: Config,
  proxyConfigs: readonly McpProxyToolConfig[],
  credentials: CredentialBroker,
): SkillUpstreamWiring {
  if (!config.skills.enabled) return { upstreams: [], drivers: [] };
  const selected = new Set(selectSkillUpstreams(config.skills.upstreams, proxyConfigs.map((cfg) => cfg.name)));
  const drivers: McpProxyDriver[] = [];
  const upstreams = proxyConfigs
    .filter((cfg) => selected.has(cfg.name))
    .map((cfg) => {
      const target = usesMintedCredential(cfg.auth) ? { ...cfg, auth: { type: 'none' as const } } : cfg;
      const driver = new McpProxyDriver(target, credentials);
      drivers.push(driver);
      return { name: cfg.name, client: createUpstreamSkillClient(driver, cfg.name) };
    });
  return { upstreams, drivers };
}

/** Persistence (policy overrides, metrics, runtime tools/profiles, approvals, tokens) and the MCP server. */
async function openPersistence(config: Config, env: NodeJS.ProcessEnv, reg: Registries, up: Upstream) {
  const { toolRegistry, toolService, profileRegistry, profileService, metrics } = reg;
  const { proxyConfigs, podResolver, refreshService, admissionSlot } = up;
  const dbTarget = resolveDbTarget(env);
  const store = await SplicedockStore.open(dbTarget);
  const guardRepo = createMcpGuardStore(store.consentDatabase());
  const runtimeSettings = createRuntimeSettingsStore(store.consentDatabase());
  // Operator-set secrets: env wins, else the encrypted runtime_settings value, resolved at every fetch.
  const urlhausFeed = config.mcp_guard.feeds.find((f) => f.type === 'urlhaus');
  const urlhausSecret = createSecretStore({
    repo: runtimeSettings,
    token: given(env[config.server.admin_token_env]),
    env,
    envName: urlhausFeed?.type === 'urlhaus' ? urlhausFeed.auth_key_env : '',
    settingKey: URLHAUS_SECRET_KEY,
    now: Date.now,
  });
  const skillsJudgeSecret = createSecretStore({
    repo: runtimeSettings,
    token: given(env[config.server.admin_token_env]),
    env,
    envName: 'SPLICEDOCK_SKILLS_JUDGE_API_KEY',
    settingKey: SKILLS_JUDGE_SECRET_KEY,
    now: Date.now,
  });
  const scanPolicyProvider = createScanPolicyProvider({
    repo: runtimeSettings,
    onError: (message) => logger.error(message),
  });
  const codeModePolicy = createCodeModePolicyProvider(runtimeSettings, () => logger.warn('Code Mode policy unavailable; using environment settings'));
  const judgeResolver = createSkillsJudgeResolver({
    env, policy: scanPolicyProvider, key: skillsJudgeSecret,
  });
  const resolveCodeModeJudge = createCodeModeJudgeResolver({
    env, policy: codeModePolicy.current, shared: judgeResolver,
    warn: reason => logger.warn('Code Mode judge configuration could not be applied; checking environment settings', { error: reason }),
  });
  // Names a wrong setting now, not at the first script.
  if ((await resolveCodeModeJudge()).kind === 'blocked') logger.warn('Code Mode refuses every script until the settings of the judge are right');
  const feeds = buildFeedProviders(config.mcp_guard.feeds, { urlhaus: () => urlhausSecret.getKey(), urlhausPresent: () => urlhausSecret.hasKey() }, (u, init) => fetch(u, init));
  const indicatorSources = [...new Set([...config.mcp_guard.indicator_sources, ...feeds.providers.map((p) => p.source)])];
  const dockwatchRepo = createDockwatchStore(store.consentDatabase());
  const sourcesRepo = createDockwatchSourcesStore(store.consentDatabase());
  const fetchText = createGuardedFetchText({
    resolveSecret: async (name) => given(env['SPLICEDOCK_SOURCE_SECRET_' + name.toUpperCase().replace(/-/g, '_')]),
  });
  const sourcesToSeed = mergeStarterPackSources(
    config.mcp_guard.starter_pack,
    config.mcp_guard.custom_sources,
    env['SPLICEDOCK_DOCKWATCH_STARTER_PACK'],
  );
  if (sourcesToSeed.length > 0) {
    const seeded = await seedConfiguredCustomSources(sourcesRepo, sourcesToSeed);
    if (seeded > 0) logger.info('Seeded Dockwatch threat sources', { count: seeded });
  }
  for (const id of await updateFeatured(sourcesRepo, Date.now())) logger.info('Built-in threat source updated to this release', { id });
  const registry = createCustomSourceRegistry({
    repo: sourcesRepo, fetchText, compile: compileClassifier, compileProcessor,
    onIssue: (id, reason) => logger.warn('Custom Dockwatch source issue', { id, reason }),
  });
  await registry.reconcile();
  // A decision, a switch or a key applies to every replica, and each keeps its own list of upstream tools.
  const reassessAll = async (): Promise<void> => {
    void invalidationBus.publish('mcp-guard');
    await refreshService.probeOnce();
  };
  // Runtime switches (admin UI → Config → Features); flipping re-assesses admissions at once.
  const flags = createRuntimeFlags({
    repo: runtimeSettings,
    extraFeatures: feedFeatures(feeds.providers.map((p) => p.source)),
    onChange: (key, enabled) => {
      logger.warn('runtime feature toggled', { key, enabled });
      skillListWatch.current?.look();
      return reassessAll();
    },
  });
  // Config-listed sources are always required (even with no key: fail closed); a feed drops out
  // while its switch is off, and an implicit, unconfigured feed (urlhaus without a key) is not required.
  const requirements = createSourceRequirements({
    explicitSources: config.mcp_guard.indicator_sources, feedSources: feeds.providers.map((p) => p.source),
    configured: feeds.configured, feedEnabled: (src) => flags.isEnabled(feedFeatureKey(src)),
  });
  const gate = config.mcp_guard.enabled || indicatorSources.length > 0 ? gateIndicatorHooks({
    repo: dockwatchRepo, sources: () => requirements.active(), maxAgeMs: config.mcp_guard.indicator_max_age_ms,
    optionalSources: () => registry.active(),
    onSourceAudit: (info) => logger.info('Custom Dockwatch source finding (not enforced)', info),
    enabled: async () => ((await requirements.anyRequirable()) || (await registry.active()).size > 0) && (await flags.isEnabled(DOCKWATCH_ENFORCEMENT)),
    blocking: () => flags.isEnabled(DOCKWATCH_BLOCKING),
    onAudit: ({ kind, detail }) => {
      if (kind === 'match') {
        const { source, kind: indicatorKind, severity, mode } = JSON.parse(detail) as IndicatorMatch;
        if (source.startsWith('custom:')) {
          if (mode === undefined || enforcementOf(mode, severity) !== 'none') {
            logger.info('Custom Dockwatch source finding (not enforced)', { source, kind: indicatorKind, label: severity, mode });
          }
          return;
        }
      }
      logger.warn('dockwatch audit-only: would block', { kind, detail });
    },
  }) : undefined;
  // Runtime kill switch; only meaningful when the guard was enabled in config at boot.
  const guardEnabled: boolean | (() => Promise<boolean>) = config.mcp_guard.enabled ? () => flags.isEnabled(MCP_GUARD) : false;
  const planOptions = { requireIndicatorSnapshot: indicatorSources.length > 0, matchIndicators: indicatorSources.length === 0 };
  const mcpPolicy = createMcpPolicyProvider({
    repo: runtimeSettings, planOptions,
    onError: () => logger.warn('MCP guard policy unavailable; using shipped checks and last valid custom rules'),
  });
  const guardHooks = config.mcp_guard.enabled ? await createGuardHooks(() => flags.isEnabled(MCP_GUARD_MASKING), logger) : undefined;
  const outsideText = config.mcp_guard.enabled ? createOutsideText({
    db: store.consentDatabase(), servers: () => proxyConfigs, enabled: guardEnabled, holds: () => flags.isEnabled(MCP_GUARD_HOLD_CHANGES),
    ttlMs: config.mcp_guard.outside_text_ttl_ms, reader: guardHooks?.changeReader, metrics, log: logger,
  }) : undefined;
  admissionSlot.bind(createAdmissionService({
    repo: guardRepo, enabled: guardEnabled,
    blocking: () => flags.isEnabled(MCP_GUARD_BLOCKING),
    onAudit: (e) => logger.warn('MCP guard audit-only: admitted despite a would-be ' + e.wouldHave, { subject: e.subjectKey, reasons: e.reasons }),
    plan: mcpPolicy.current, fallbackPlan: buildDefaultPlan(planOptions), judge: createMcpManifestJudge(judgeResolver, fetch, Date.now, createMcpJudgeCache(store.consentDatabase())),
    now: Date.now, newId: randomUUID, readFirst: guardHooks?.readFirst, observe: outsideText?.observe,
    evidence: gate?.evidence,
    extraFacts: gate?.extraFacts,
    capture: gate?.capture,
  }));
  // Skills are compared with the built-in lists (ADR 0020). The watch starts once the skills are loaded.
  const skillLists = createSkillThreatLists({
    repo: dockwatchRepo,
    active: () => registry.active(),
    enabled: async () => config.mcp_guard.enabled && (await flags.isEnabled(DOCKWATCH_ENFORCEMENT)),
    blocking: () => flags.isEnabled(DOCKWATCH_BLOCKING),
    onMention: (info) => logger.warn('Skill mentions entries of a threat list', info),
  });
  const skillListWatch: { current?: ReturnType<typeof watchSkillThreatLists> } = {};
  /** A list, a source or its mode changed: check the MCP servers again, and the skills if it matters to them. */
  const listsChanged = async (): Promise<void> => {
    skillListWatch.current?.look();
    await refreshService.probeOnce();
  };
  const firstCheck = up.firstCheck ?? refreshService.probeOnce();
  const feedLoop = config.mcp_guard.enabled ? startFeedLoop({
    repo: dockwatchRepo, built: feeds, intervalMs: config.mcp_guard.feed_refresh_ms,
    intervalOf: (source) => registry.intervalOf(source),
    // A source that must always be fresh follows the guard's limit, like the built-in feeds.
    maxAgeOf: (source) => {
      const own = config.mcp_guard.indicator_sources.includes(source) ? undefined : registry.maxAgeOf(source);
      return own ?? config.mcp_guard.indicator_max_age_ms;
    },
    enabled: async (source) => (await flags.isEnabled(DOCKWATCH_FEEDS))
      && (source.startsWith('custom:') || (await flags.isEnabled(feedFeatureKey(source)))),
    holder: `${hostname()}:${process.pid}`, onPublished: listsChanged,
  }) : undefined;
  const customFeeds = connectCustomSourceFeeds(
    registry, feeds.providers, (providers) => feedLoop?.reconcile(providers), listsChanged,
  );
  const stopFeeds = () => { customFeeds.stop(); feedLoop?.(); skillListWatch.current?.stop(); };
  let lastReprobe = 0;
  const callGuard = createCallGuard({
    repo: guardRepo, enabled: guardEnabled, now: Date.now,
    ttlMs: config.mcp_guard.sensitivity_ttl_ms, secrets: createPatternSecretMatcher(), masking: guardHooks?.masking,
    onEvent: event => metrics.mcpGuardEvents.inc({ event }),
    evidenceFresh: gate?.evidenceFresh,
    currentEvidence: gate?.evidence,
    staleSources: gate?.staleSources,
    // A call that meets a newer snapshot waits for its own upstream to be re-assessed.
    reassess: createBoundedReassess({ upstreams: () => proxyConfigs, refresh: cfg => refreshService.refreshOne(cfg), timeoutMs: REASSESS_TIMEOUT_MS }),
    // Still behind afterwards: it stays denied, and a full re-probe (debounced) re-binds the admissions.
    onEvidenceStale: () => {
      const t = Date.now();
      if (t - lastReprobe < REPROBE_DEBOUNCE_MS) return;
      lastReprobe = t;
      void refreshService.probeOnce().catch(() => undefined);
    },
  });
  // Guard off: no review API and no replay capture (behaviour identical to before).
  const mcpReviewService = config.mcp_guard.enabled ? createReviewService({
    repo: guardRepo, onDecided: async decision => { await outsideText?.decided(decision); await reassessAll(); },
  }) : undefined;
  // Decisions go through the operator consent flow; the approval service is built later.
  const mcpApprovalsSlot: { current?: ReviewApprovals; stopSweep?: () => void } = {};
  const mcpReviews: McpReviewPort | undefined = mcpReviewService && {
    listPending: () => mcpReviewService.listPending(),
    async decide(input) {
      const approvals = mcpApprovalsSlot.current;
      if (!approvals) throw new Error('mcp review approvals not ready');
      const r = await approvals.requestDecision(input);
      return r.outcome === 'requested' ? { outcome: 'requested', approvalId: r.approvalId } : { outcome: r.outcome };
    },
  };
  const upstreams = new McpUpstreamManager(proxyConfigs, toolRegistry, refreshService, store, logger);
  await seedProfilesFromConfig(store, config.profiles, logger, yamlManifestCodec);
  // 4.0 moved backend credentials onto the tool; drop the key from manifests stored before that.
  await stripLegacyProfileCredentials(store, logger, yamlManifestCodec);
  const stopTokenSweep = startTokenSweep(store, config.server.token_policy, metrics);
  const argsGuardSlot = createArgsGuardSlot();
  const codeModeGateSlot = createCodeModeGateSlot(true);
  const traceReviewSlot = createTraceReviewSlot(true);
  const toolCallObserverSlot = createToolCallObserverSlot();
  // Skills (ADR 0012): build the catalog from the filesystem plus any opted-in
  // upstreams and install the builtin fallback tools. Disabled config yields no
  // registry and no tools, leaving the server exactly as it was before skills.
  const skillUpstreams = buildSkillUpstreams(config, proxyConfigs, reg.credentials);
  // Suspicious skill content needs a human decision; the coordinator owns the
  // durable skill_reviews row and creates the short-lived approval requests.
  const skillObserver = createSkillObserver(reg.metrics);
  const skillReviews = new SkillReviewCoordinator({ reviews: store, onDecided: skillObserver.onReviewDecision });
  // The start waits once for all servers: for their tools, their skills and those added in the admin UI.
  const [skills] = await Promise.all([buildSkillRegistry(config.skills, skillUpstreams.upstreams, {
    scan: config.skills.scan,
    reviewStore: repositorySkillReviewStore(store),
    scanPolicy: scanPolicyProvider,
    onReviewNeeded: skillReviews.onReviewNeeded,
    onScanOutcome: skillObserver.onScanOutcome,
    // Always present: the endpoint is resolved per call (env, else panel + stored key). An
    // unconfigured judge reports "unavailable", so new skills wait in pending_review.
    semanticReview: createSkillSemanticReview(judgeResolver),
    threatLists: skillLists,
  }, { bundled: true }), upstreams.syncFromStore(), firstCheck]);
  if (skills !== undefined) {
    skillReviews.bindRegistry(skills);
    // Without the scanner no scan uses the lists, so they would look outdated after each one.
    if (config.skills.scan.enabled) {
      skillListWatch.current = watchSkillThreatLists(skillLists, () => skills.refresh({ collect: true }));
      skillListWatch.current.look(); // a list may have arrived during the first scan
    }
  }
  // Per-skill read counts: persisted hourly buckets shared by every replica.
  const skillUsage = skills === undefined ? undefined : new SkillUsageRecorder({ store, metrics: reg.metrics });
  skillUsage?.start();
  installSkillsBuiltinTools(skills, profileService, config.skills.maxResponseBytes, skillUsage);
  // skill__learn (ADR 0015): registered only when a learn root is configured;
  // each profile still needs `skill_learn: true` for the tool to be offered.
  registerSkillLearnTool(
    createSkillsLearn({
      skills: config.skills,
      registry: skills,
      reviews: repositorySkillReviewStore(store),
      rules: rulesSourceFrom(scanPolicyProvider),
      // Skill content is never logged: only identifiers, digest and verdicts.
      audit: (event) => logger.info('Skills learn requested', { ...event }),
    }),
  );
  // Discovery hints (ADR 0019): the index builds lazily, on the first request that wants
  // hints, and only then; the runtime toggle is read per request.
  const skillHints = skills === undefined ? undefined : createDiscoveryHints({
    skills,
    toolNames: () => toolRegistry.getAllTools().map((entry) => entry.mcpDef.name),
    toolRevision: () => toolRegistry.revision,
    flags,
    config: config.skills.discoveryHints,
    usage: skillUsage,
    metrics: reg.metrics,
  });
  const mcpServer = createMcpServer({
    skillUsage,
    skillHints: skillHints?.port,
    guard: admissionSlot.service,
    callGuard,
    changeLock: outsideText?.lock,
    sensitiveNamespaces: config.mcp_guard.sensitive_namespaces,
    replayProjections: config.mcp_guard.enabled ? createReplayProjectionStore(store.consentDatabase()) : undefined,
    argsGuard: argsGuardSlot.guard,
    codeModeGate: codeModeGateSlot.gate,
    traceReview: traceReviewSlot.review,
    onToolCall: toolCallObserverSlot.observe,
    config, profileService, toolRegistry, proxyConfigs, podResolver, metrics, store, credentials: reg.credentials, skills,
  });

  const reloadMcpGuard = async () => {
    flags.invalidate();
    mcpPolicy.invalidate();
    codeModePolicy.invalidate();
    scanPolicyProvider.invalidate();
    if (config.mcp_guard.enabled) await refreshService.probeOnce();
  };
  const { invalidationBus, cacheSync } = await createCacheSync({
    store, dbTarget, config, toolRegistry, toolService, profileRegistry, upstreams, credentials: reg.credentials, skills,
    invalidateScanPolicy: () => scanPolicyProvider.invalidate(), reloadMcpGuard,
  });
  const dockwatchPolicies = createDockwatchPolicyPorts({ repo: runtimeSettings, bus: invalidationBus, reload: reloadMcpGuard });
  const publishSharedChange = async (kind: 'skills') => {
    await Promise.all([invalidationBus.publish(kind), invalidationBus.publish('mcp-guard')]);
    void reloadMcpGuard().catch(() => logger.warn('Dockwatch policy reload failed'));
    // The bus only reaches the other replicas; this one applies the new rules or judge itself.
    // Not awaited: the model may be asked about up to 20 skills.
    skills?.resetModelBackoff();
    void skills?.refresh().catch((err: unknown) => logger.warn('skill rescan after a policy change failed', { error: err instanceof Error ? err.message : String(err) }));
  };
  // A skill_review decision must reach sibling replicas, which only rescan on a 'skills' message.
  skillReviews.bindPublisher(invalidationBus);
  // Re-register UI/API-added tools and profiles persisted from previous runs.
  await loadRuntimeTools(store, toolRegistry, toolService, logger, config.server.cli_whitelist);
  await upstreams.syncFromStore(); // what another replica changed since the first time
  const openHanded = proxyConfigs.filter(cfg => cfg.allow_secrets).map(cfg => cfg.name);
  if (config.mcp_guard.enabled && openHanded.length > 0) logger.info('mcp guard lets secrets through', { upstreams: openHanded });
  await loadRuntimeProfiles(store, profileRegistry, logger, yamlManifestCodec);
  const dockwatchPresent = () => config.mcp_guard.enabled || indicatorSources.length > 0 || registry.sources().length > 0;
  const dockwatch: DockwatchStatusPort | undefined = !dockwatchPresent() ? undefined : {
    ...buildDockwatchStatusPort(dockwatchRepo, async () => [...await requirements.active(), ...registry.sources()], config.mcp_guard.indicator_max_age_ms),
    events: (limit: number) => buildDockwatchEvents(dockwatchRepo, guardRepo, limit),
  };
  const dockwatchSources = createCustomSourcesPort({
    repo: sourcesRepo, dockwatch: dockwatchRepo, fetchText, compile: compileClassifier, compileProcessor,
    maxAgeMs: config.mcp_guard.indicator_max_age_ms, polling: config.mcp_guard.enabled, onChanged: customFeeds.onChanged,
    ...(skills !== undefined && config.skills.scan.enabled ? { mentions: () => skills.mentions() } : {}),
  });
  registerDockwatchBuiltinTools(dockwatchSources);
  registerToolAuthoringBuiltinTools({
    proposals: store,
    toolRegistry,
    profileRegistry,
    mcpUpstreams: upstreams,
    cliWhitelist: config.server.cli_whitelist,
    mcpUpstreamAllowlist: config.server.mcp_upstream_allowlist,
  });
  // Admin Config → API keys; a changed key re-assesses admissions at once.
  const featureSecrets = createFeatureSecretsPort({
    urlhaus: urlhausFeed?.type === 'urlhaus'
      ? { store: urlhausSecret, envName: urlhausFeed.auth_key_env, available: Boolean(env[config.server.admin_token_env]) }
      : undefined,
    skillsJudge: {
      store: skillsJudgeSecret, envName: 'SPLICEDOCK_SKILLS_JUDGE_API_KEY', available: Boolean(env[config.server.admin_token_env]),
      onChange: () => publishSharedChange('skills'),
    },
    onChange: reassessAll,
    onKeyChanged: () => feedLoop?.kick('urlhaus:hosts'),
    warn: (m) => logger.warn(m),
  });
  // Dockwatch → Skill scanning: edit rules, judge criteria and exemptions without a redeploy.
  const scanPolicyPort = createScanPolicyPort({
    store: createScanPolicyStore({ repo: runtimeSettings }),
    provider: scanPolicyProvider,
    publish: publishSharedChange,
    env,
    judge: judgeResolver,
    exemptedPaths: () => skills?.exemptedPaths() ?? [],
  });
  return { store, mcpReviews, outsideText, dockwatch, dockwatchSources, dockwatchPresent, canMask: guardHooks !== undefined, flags, featureSecrets, scanPolicyPort, dockwatchPolicies, mcpReviewService, mcpApprovalsSlot, upstreams, skills, skillUsage, skillReviews, scanPolicyProvider, skillDrivers: skillUpstreams.drivers, stopTokenSweep, stopFeeds, mcpServer, skillHints, argsGuardSlot, codeModeGateSlot, traceReviewSlot, toolCallObserverSlot, resolveCodeModeJudge, invalidationBus, cacheSync };
}

type Persistence = Awaited<ReturnType<typeof openPersistence>>;

/** Audit, policy, breaker, approvals; installs the passthrough hooks and the SIGHUP reload. */
async function buildPolicyServices(config: Config, env: NodeJS.ProcessEnv, reg: Registries, db: Persistence) {
  const { store, invalidationBus, cacheSync } = db;
  const { metrics } = reg;
  const auditBuffer = new AuditBuffer(2000, store);
  await auditBuffer.start();
  const toolMetrics = new ToolMetrics(store, 10_000);
  await toolMetrics.start();
  const policyDefaults: PolicyDefaultsRef = { current: config.policy_defaults };
  const toolConfigFor = (name: string) => reg.toolRegistry.byConfigName().get(name)?.config;
  const policyStore = new PolicyStore(
    store,
    createFilePolicySource(name => reg.profileRegistry.getProfile(name), policyDefaults),
    createAccessPolicyValidator(toolConfigFor, builtinCliProfiles),
  );
  policyStore.onChange(invalidatePolicyForTool);
  // Tell sibling replicas to drop their compiled-policy cache after the override committed.
  policyStore.onChange((tool) => { void invalidationBus.publish('policy', tool); });
  if (store.isPostgres) cacheSync.startReconcile();

  const breaker = await createBreaker(store, config, metrics);
  const { approvalService, pushStore, pushNotifier } = createApprovals(store, config, metrics, env, {
    onDecision: async (info) => {
      await db.skillReviews.onDecision(info);
      if (info.decision === 'approved' || info.decision === 'rejected') await db.mcpApprovalsSlot.current?.onDecision(info);
    },
  });
  if (db.mcpReviewService) {
    db.mcpApprovalsSlot.current = createReviewApprovals({ review: db.mcpReviewService, approvals: approvalService, aboutTools: db.outsideText?.aboutTools });
    // Held MCP subjects show up in the central Approvals queue without a click in Dockwatch.
    db.mcpApprovalsSlot.stopSweep = startProposalSweep(db.mcpApprovalsSlot.current, MCP_PROPOSAL_SWEEP_MS);
  }
  db.skillReviews.bindApprovals(approvalService);
  // The catalog was scanned before the approval service existed. Look through it again: suspicious
  // skills get their first (capped) batch of review requests, and the model is asked about new ones.
  // The start does not wait for that, and the first catalog stands when it fails.
  void db.skills?.refresh({ collect: true }).catch((err: unknown) => {
    logger.warn('skill rescan after approval wiring failed', { error: err instanceof Error ? err.message : String(err) });
  });
  setApprovalWaitHandler(async (id, timeout, caller, signal) => await approvalService.wait(id, timeout, caller, signal));
  const hookDeps = {
    policyStore, auditBuffer, toolMetrics, metrics, breaker, approvalService,
    originOf: (tool: string) => {
      const entry = reg.toolRegistry.getTool(tool);
      return entry && originOf(entry);
    },
  };
  configurePassthrough(createToolHooks(hookDeps));
  db.argsGuardSlot.bind(createToolArgsGuard(hookDeps));
  db.toolCallObserverSlot.bind(createToolCallObserver(hookDeps));
  const codeModeHooks = createRuntimeCodeModeHooks(db.resolveCodeModeJudge, hookDeps);
  db.codeModeGateSlot.bind(codeModeHooks.gate);
  db.traceReviewSlot.bind(codeModeHooks.review);
  // Validate the complete config before reloading breaker and consent strength.
  const configReloader = createConfigReloader(() => loadConfig(CONFIG_PATH), { breaker, policy: { reconfigureDefaults: (next) => { policyDefaults.current = next; policyStore.notifyFileChange(); } } }, logger);
  process.on('SIGHUP', () => { void configReloader.reload(); });
  return { auditBuffer, toolMetrics, policyStore, breaker, approvalService, pushStore, pushNotifier };
}

type PolicyServices = Awaited<ReturnType<typeof buildPolicyServices>>;

/** Admin API entry adapter. */
/** Adapts RuntimeFlags to the admin's structural port; Dockwatch toggles only act when feeds/sources exist. */
function createFeatureTogglesPort(flags: RuntimeFlags, dockwatchPresent: () => boolean, guardConfigured: boolean, canMask: boolean, skillsEnabled: boolean): FeatureTogglesPort {
  const dockwatchKey = (key: string): boolean => key === DOCKWATCH_ENFORCEMENT || key === DOCKWATCH_FEEDS || key === DOCKWATCH_BLOCKING || isFeedFeatureKey(key);
  const available = (key: string): boolean => key === SKILLS_DISCOVERY_HINTS ? skillsEnabled : key === MCP_GUARD || key === MCP_GUARD_BLOCKING || key === MCP_GUARD_HOLD_CHANGES ? guardConfigured : key === MCP_GUARD_MASKING ? canMask : dockwatchPresent() || !dockwatchKey(key);
  return {
    list: async () => (await flags.list()).map((f) => ({
      key: f.key, label: f.label, description: f.description, warning: f.warning,
      enabled: f.enabled, available: available(f.key), updatedAt: f.updatedAt, updatedBy: f.updatedBy,
    })),
    set: async (key, enabled, actor) => {
      if (!available(key)) return { ok: false, reason: 'unavailable' };
      const r = await flags.set(key, enabled, actor);
      return r.ok ? { ok: true } : { ok: false, reason: 'unknown' };
    },
  };
}

async function startAdminServer(config: Config, reg: Registries, db: Persistence, svc: PolicyServices) {
  // proxyDrivers map is empty (no shared connections); the status route lists
  // zero upstreams but tool counts still reflect the refresh-populated registry.
  const skillRegistry = db.skills;
  const dockwatchSourceOptions = { dockwatchSources: db.dockwatchSources };
  const adminServer = await createAdminServer(
    reg.toolRegistry, reg.profileRegistry, reg.toolService, reg.profileService, new Map(), config, reg.metrics,
    {
      auditBuffer: svc.auditBuffer, toolMetrics: svc.toolMetrics, policyStore: svc.policyStore, cliProfiles: builtinCliProfiles, approvalService: svc.approvalService,
      mcpReviews: db.mcpReviews, outsideText: db.outsideText?.port, dockwatch: db.dockwatch,
      ...dockwatchSourceOptions,
      featureToggles: createFeatureTogglesPort(db.flags, db.dockwatchPresent, config.mcp_guard.enabled, db.canMask, config.skills.enabled),
      featureSecrets: db.featureSecrets, scanPolicy: db.scanPolicyPort, dockwatchPolicies: db.dockwatchPolicies,
      store: db.store, mcpUpstreams: db.upstreams, breaker: svc.breaker,
      pushStore: svc.pushStore, pushNotifier: svc.pushNotifier, invalidation: db.invalidationBus,
      credentials: reg.credentials,
      skillUsage: db.skillUsage,
      ...(db.skillHints ? { skillLinks: { links: db.skillHints.links } } : {}),
      skillsCatalog: createSkillsCatalog({ skills: db.skills, store: db.store, profiles: reg.profileRegistry, pod: hostname() }),
      refreshSkills: skillRegistry === undefined ? undefined : async () => {
        // An operator asks for this, so do not wait out the back-off of a judge that failed before.
        skillRegistry.resetModelBackoff();
        await skillRegistry.refresh();
        return { count: skillRegistry.count, rejections: skillRegistry.rejections.length };
      },
      skillsUpload: createSkillsUpload({ skills: config.skills, registry: skillRegistry, rules: rulesSourceFrom(db.scanPolicyProvider) }),
      skillsContents: createSkillsContents({ skills: config.skills, registry: skillRegistry }),
      skillsWithdraw: createSkillsWithdraw({ skills: config.skills, registry: skillRegistry }),
      skillsStatus: async () => {
        if (db.skills === undefined) return { enabled: false, count: 0, rejections: [] };
        const contentKey = (path: string, digest: string | undefined): string => `${path}\0${digest ?? ''}`;
        const findingsOf = new Map<string, ReturnType<typeof parseFindings>>();
        try {
          for (const review of await db.store.listSkillReviews()) {
            findingsOf.set(contentKey(review.skill_path, review.aggregate_digest), parseFindings(review.findings_json));
          }
        } catch {
          // Findings are a convenience; the status must not fail without them.
        }
        return {
          enabled: true,
          count: db.skills.count,
          rejections: db.skills.rejections.map(r => ({
            path: r.path,
            reason: r.reason,
            ...(r.reason === 'blocked' || r.reason === 'pending_review'
              ? { findings: findingsOf.get(contentKey(r.path, r.digest))?.map(f => ({ ...f })) ?? [] }
              : {}),
          })),
        };
      },
    },
  );
  const listen = adminListenOptions(config.server);
  await adminServer.listen(listen);
  logger.info('Admin API listening', { host: listen.host, port: listen.port });
  return adminServer;
}

type AdminServer = Awaited<ReturnType<typeof startAdminServer>>;

function installShutdown(env: NodeJS.ProcessEnv, reg: Registries, db: Persistence, svc: PolicyServices, adminServer: AdminServer, stopTracing: () => Promise<void>): void {
  registerShutdown({
    mcpServer: db.mcpServer,
    drainTimeoutMs: drainTimeoutMs(env),
    stops: [() => closeAdminServer(adminServer), () => db.cacheSync.stop(), () => db.invalidationBus.stop(), () => svc.auditBuffer.stop(), () => svc.toolMetrics.stop(), () => svc.approvalService.stop(), () => Promise.all(db.skillDrivers.map((driver) => driver.disconnect().catch(() => undefined))), () => reg.credentials.close(), db.stopTokenSweep, db.stopFeeds, () => db.mcpApprovalsSlot.stopSweep?.(), () => db.skillUsage?.stop(), () => db.skillHints?.index.stop(), () => db.store.close(), stopTracing],
  });
}

async function main(): Promise<void> {
  const env = process.env;
  const config = loadRuntimeConfig();
  // Env wins over the config file; both default to info/json.
  setLogLevel(logLevelFromEnv(env) ?? config.observability.logging.level);
  setLogFormat(logFormatFromEnv(env) ?? config.observability.logging.format);
  for (const warning of envWarnings(env)) logger.warn(warning);
  const otlp = resolveOtlpSettings(config.observability.otlp, env);
  const stopTracing = otlp ? startTracing(otlp) : async () => {};
  warnIfProfileTokenOptional(config.server);
  const reg = await buildRegistries(config);
  const up = discoverUpstreams(config, reg);
  const db = await openPersistence(config, env, reg, up);
  const svc = await buildPolicyServices(config, env, reg, db);
  const adminServer = await startAdminServer(config, reg, db, svc);
  installShutdown(env, reg, db, svc, adminServer, stopTracing);
  // Accept MCP calls only after the catalog and the policy and approval hooks are ready.
  const listen = mcpListenOptions(config.server);
  db.mcpServer.listen(listen);
  await once(db.mcpServer, 'listening'); // Rejects when the port is in use.
  logger.info('MCP server listening', { host: listen.host, port: listen.port });
}

const answer = answerTo(process.argv[2]);
if (process.argv[2] === 'db') {
  void import('./services/database/adapters/cli/migrate.js').then(m => m.runDbCli(process.argv.slice(3), process.env)).then(code => process.exit(code));
} else if (process.argv[2] === 'demo') {
  const stopped = new AbortController();
  // SIGHUP too: it arrives when the terminal closes, and the gateway would take it as "reload".
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(name, () => { stopped.abort(); });
  void import('./demo.js')
    .then(m => m.runDemo({ env: process.env, say: line => { process.stdout.write(`${line}\n`); }, signal: stopped.signal }))
    .then(code => process.exit(code));
} else if (answer) {
  process.stdout.write(`${answer.text}\n`);
  process.exit(answer.code);
} else main().catch(err => {
  logger.error('startup failed', {
    error: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
  });
  process.exit(1);
});
