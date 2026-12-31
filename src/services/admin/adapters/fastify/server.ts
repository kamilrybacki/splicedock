import type {CircuitBreaker} from '../../../policy/breaker/index.js';
import { ConsentStore } from '../../../approvals/consent/store.js';
import { WebAuthnConsent } from '../../../approvals/adapters/fastify/webauthn.js';
import { registerConsentRoutes, registerEnrollmentRoutes, registerWeakConsentRoutes } from '../../../approvals/adapters/fastify/server.js';
import { timingSafeEqual } from 'node:crypto';
import Fastify from 'fastify';
import sensible from '@fastify/sensible';
import rateLimit from '@fastify/rate-limit';
import formbody from '@fastify/formbody';
import { renderToolMetrics } from '../../../metrics/adapters/prometheus/tool-metrics.js';
import { buildAdminAuthHook, buildAdminTokenSet } from './auth.js';
import { answerError, answerErrors } from './errors.js';
import { resolveNamedAdminTokens } from './tokens.js';
import { given } from '../../../../common/env.js';
import { registerMcpUpstreamRoutes } from './routes/mcp/upstreams.js';
import type { McpUpstreamManager } from '../../../upstreams/base.js';
import { registerToolRoutes } from './routes/tools.js';
import { registerToolProposalRoutes } from './routes/tool-proposals.js';
import { rowToToolProposalView } from '../../../tools/adapters/proposals.js';
import { registerProfileRoutes } from './routes/profiles.js';
import { registerProfileTokenRoutes } from './routes/profiles/tokens.js';
import { registerManifestRoutes } from './routes/manifest.js';
import { registerStatusRoutes } from './routes/status.js';
import { registerPolicyRoutes, type PolicyRouteTools } from './routes/policies.js';
import type { CliProfileRegistry } from '../../../policy/cli/profiles/index.js';
import { registerAuditRoutes } from './routes/audit.js';
import { registerUsageRoutes } from './routes/usage.js';
import { registerMcpReviewRoutes, type McpReviewPort } from './routes/mcp-reviews.js';
import { registerDockwatchRoutes, type DockwatchStatusPort } from './routes/dockwatch.js';
import { registerOutsideTextRoutes, type OutsideTextPort } from './routes/outside-text.js';
import { registerApprovalRoutes, type ApprovalSkillReviews } from './routes/approvals.js';
import { registerPushRoutes } from './routes/push.js';
import { registerWebUiRoutes } from './web.js';
import type { ToolRegistry } from '../../../tools/registry.js';
import type { ProfileRegistry } from '../../../profiles/registry.js';
import type { ToolDefinitions } from '../../../tools/base.js';
import type { ProfileAccess } from '../../../profiles/base.js';
import type { McpProxyDriver } from '../../../upstreams/adapters/mcp/driver.js';
import type { SplicedockConfig } from '../../../../config/types.js';
import type { MetricsExposition, MetricsPort } from '../../../../contracts/outbound/metrics.js';
import type { AuditBuffer } from '../../../audit/base.js';
import type { ToolMetrics } from '../../../metrics/base.js';
import type { PolicyStore } from '../../../policy/base.js';
import type { ApprovalService } from '../../../approvals/base.js';
import type { SplicedockStore } from '../../../database/adapters/store.js';
import type { PushSubscriptionStore } from '../../../database/adapters/push/store.js';
import type { PushNotifier } from '../../../approvals/adapters/push/web/notifier.js';
import type { CredentialBroker } from '../../../secrets/base.js';
import type { InvalidationPublisher } from '../../../../contracts/outbound/invalidation/bus.js';
import type { CustomSourcesPort, DockwatchPolicyPorts, FeatureSecretsPort, ScanPolicyWebPort, FeatureTogglesPort, SkillReviewFindingView, SkillReviewView, SkillUsagePort, SkillLinksPort, SkillsCatalog, SkillsRefreshResult, SkillsStatus, SkillsUploadPort, SkillsContentsPort, SkillsWithdrawPort } from './web/types.js';
import { parseFindings } from '../../../skills/base.js';

export interface AdminExtras {
  auditBuffer: AuditBuffer;
  toolMetrics: ToolMetrics;
  policyStore: PolicyStore;
  // CLI profiles for compiling policy overrides (composition root supplies builtins).
  cliProfiles: CliProfileRegistry;
  approvalService?: ApprovalService;
  /** Operator review of held MCP subjects (ADR 0017); absent when the guard is off. */
  mcpReviews?: McpReviewPort;
  /** Which tools change something, and what came after text from outside; absent without MCP Guard. */
  outsideText?: OutsideTextPort;
  dockwatch?: DockwatchStatusPort;
  featureToggles?: FeatureTogglesPort;
  featureSecrets?: FeatureSecretsPort;
  scanPolicy?: ScanPolicyWebPort;
  dockwatchPolicies?: DockwatchPolicyPorts;
  dockwatchSources?: CustomSourcesPort;
  breaker?:CircuitBreaker;
  // When present, runtime http/cli tools added via the API are persisted.
  store?: SplicedockStore;
  pushStore?: PushSubscriptionStore;
  pushNotifier?: PushNotifier;
  // Announces committed tool/profile writes to sibling replicas (Postgres only).
  invalidation?: InvalidationPublisher;
  // Runtime mcp_proxy upstream management (admin API + Add-tool wizard).
  mcpUpstreams?: McpUpstreamManager;
  // Revokes a deleted profile's minted credentials.
  credentials?: CredentialBroker;
  // Read-only skills catalog summary for the config page. The composition root
  // supplies it so the admin layer does not import the skills service.
  skillsStatus?: () => SkillsStatus | Promise<SkillsStatus>;
  /** Catalog for the Skills page. Supplied by the composition root so the admin layer never imports the skills service. */
  skillsCatalog?: () => SkillsCatalog | Promise<SkillsCatalog>;
  /** Per-skill read counts shown on the Overview and Skills pages. */
  skillUsage?: SkillUsagePort;
  /** Discovery-hint links shown on the Skills page (ADR 0019). */
  skillLinks?: SkillLinksPort;
  /** Rescans skills on disk (POST /admin/skills/refresh). */
  refreshSkills?: () => Promise<SkillsRefreshResult>;
  /** Skill bundle upload (POST /admin/skills/upload); absent when disabled. */
  skillsUpload?: SkillsUploadPort;
  /** Read-only Contents viewer + recoverable withdraw (Skills page); absent when disabled. */
  skillsContents?: SkillsContentsPort;
  skillsWithdraw?: SkillsWithdrawPort;
}

/** Constant-time bearer check (length guard first: timingSafeEqual throws on unequal lengths). */
function bearerMatches(header: string | undefined, expected: string): boolean {
  const m = typeof header === 'string' ? /^Bearer\s+(.+)$/.exec(header.trim()) : null;
  if (!m) return false;
  const got = Buffer.from(m[1].trim());
  const want = Buffer.from(expected);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function createAdminServer(
  toolRegistry: ToolRegistry,
  profileRegistry: ProfileRegistry,
  toolService: ToolDefinitions,
  profileService: ProfileAccess,
  proxyDrivers: Map<string, McpProxyDriver>,
  config: SplicedockConfig,
  metrics?: MetricsPort & MetricsExposition,
  extras?: AdminExtras,
) {
  const adminToken = given(process.env[config.server.admin_token_env]);
  if (!adminToken) {
    throw new Error(`Admin token env var '${config.server.admin_token_env}' is not set`);
  }

  // Legacy token → identity "admin"; each named token → its own name (the approver identity).
  const adminTokens = buildAdminTokenSet(adminToken, resolveNamedAdminTokens(config.server.admin_tokens ?? []));

  const app = Fastify({ logger: false, frameworkErrors: answerError });
  app.decorateRequest('adminIdentity', undefined);
  answerErrors(app);
  app.register(sensible);
  // Needed for the /admin/login form (application/x-www-form-urlencoded).
  await app.register(formbody);
  // A request without a body may still say that it sends JSON, as the admin UI and many clients do.
  const json = app.getDefaultJsonParser('error', 'error');
  app.addContentTypeParser<string>('application/json', { parseAs: 'string' }, (req, body, done) => {
    if (body === '') done(null, undefined); else json(req, body, done);
  });

  // Policy routes and the WebUI address tools by config name; the registry
  // holds one entry per exposed MCP tool (e.g. <name>__help and <name>__run),
  // so collapse them to one config each. Runtime-added tools are included.
  const policyTools: PolicyRouteTools = {
    list: () => [...toolRegistry.byConfigName().values()].map(e => e.config),
    get: name => toolRegistry.byConfigName().get(name)?.config,
  };
  // Join skill_review approvals to the findings stored in skill_reviews. The
  // admin layer only receives display-ready (still escaped at render time)
  // values; the source rows never leave the database adapter.
  const parseFindingViews = (json: string): SkillReviewFindingView[] =>
    parseFindings(json).map(f => ({ ruleId: f.ruleId, severity: f.severity, file: f.file, line: f.line, excerpt: f.excerpt }));
  const skillReviews: ApprovalSkillReviews | undefined = extras?.store === undefined ? undefined : {
    async forApprovals(ids) {
      const views = new Map<string, SkillReviewView>();
      if (ids.length === 0) return views;
      const wanted = new Set(ids);
      try {
        for (const row of await extras.store!.listSkillReviews()) {
          if (row.approval_id !== null && wanted.has(row.approval_id)) {
            views.set(row.approval_id, { skill_path: row.skill_path, findings: parseFindingViews(row.findings_json) });
          }
        }
      } catch {
        // Findings are a convenience; a lookup failure never breaks approvals.
      }
      return views;
    },
  };

  // Rate limiting — applied to all routes.
  await app.register(rateLimit, { max: 120, timeWindow: '1 minute' });

  const consent = extras?.store ? new WebAuthnConsent(new ConsentStore(extras.store.consentDatabase(),event=>metrics?.consent.inc({level:'strong',event})), config.server.consent,(event,latency,level='strong')=>{metrics?.consent.inc({level,event});if(latency!==undefined)metrics?.consentLatency.observe({level},latency);}) : undefined;
  if(consent) registerWeakConsentRoutes(app,consent);
  if(consent) metrics?.setPendingApprovalCollector(async ()=> (await consent.store.db.prepare("SELECT count(*) AS n FROM pending_approvals WHERE status='pending' AND expires_at>?").get(Date.now()) as {n:number}).n);
  if(consent) await app.register(async scope=>registerConsentRoutes(scope,consent,extras?.approvalService?(id,by)=>extras.approvalService!.reject(id,by):undefined));

  // Public routes (no auth required) — health check and metrics for k8s/Docker probes.
  app.get('/api/v1/health', async (_req, reply) => {
    reply.send({ data: { status: 'ok' } });
  });

  // Optional scrape token: when the env var named by server.metrics_token_env is
  // set, /metrics requires `Authorization: Bearer <token>`; unset keeps it open.
  const metricsToken = given(process.env[config.server.metrics_token_env ?? 'SPLICEDOCK_METRICS_TOKEN']);

  // GET /metrics — Prometheus exposition format (unauthenticated, scraped by Prometheus).
  // Combines the legacy process/registry metrics with splicedock_cli_* counters
  // when the WebUI extras are wired.
  app.get('/metrics', async (req, reply) => {
    if (metricsToken && !bearerMatches(req.headers['authorization'], metricsToken)) {
      reply.status(401).header('WWW-Authenticate', 'Bearer').send('unauthorized');
      return;
    }
    if (extras?.toolMetrics) {
      const legacy = metrics ? await metrics.exposition() : '';
      reply.header('Content-Type', metrics?.contentType ?? 'text/plain; version=0.0.4');
      return legacy + renderToolMetrics(extras.toolMetrics.localCounters());
    }
    if (!metrics) {
      reply.status(503).send('metrics not configured');
      return;
    }
    reply.header('Content-Type', metrics.contentType);
    return metrics.exposition();
  });

  // Authenticated routes are registered in an encapsulated plugin that adds the
  // auth hook to its own scope only — keeping the health route above public.
  await app.register(async (authed) => {
    authed.addHook('preHandler', buildAdminAuthHook(adminTokens));
    if(extras?.breaker){
      authed.get('/api/v1/breaker',async()=>await extras.breaker!.list());
      authed.post<{Params:{scope:string;action:string}}>('/api/v1/breaker/:scope/:action',async(req,reply)=>{
        if(!['reset','trip'].includes(req.params.action))return reply.code(404).send({error:{code:'not_found',message:"The action is 'trip' or 'reset'"}});
        // Identity is established by the admin auth hook; reasons are fixed codes, never request text.
        const ok=await extras.breaker!.control(req.params.scope,req.params.action==='trip',req.adminIdentity ?? 'admin');
        return ok?{ok:true}:reply.code(404).send({error:{code:'not_found',message:`The breaker has not seen the scope '${req.params.scope}' yet`}});
      });
    }
    if(consent) registerEnrollmentRoutes(authed,consent);
    registerStatusRoutes(authed, toolRegistry, proxyDrivers);
    registerToolRoutes(authed, toolRegistry, toolService, extras?.store, config.server.cli_whitelist, extras?.invalidation);
    if (extras?.store) {
      registerToolProposalRoutes(authed, {
        store: extras.store,
        toolRegistry,
        toolService,
        mcpUpstreams: extras.mcpUpstreams,
        cliWhitelist: config.server.cli_whitelist,
        mcpUpstreamAllowlist: config.server.mcp_upstream_allowlist,
        invalidation: extras.invalidation,
      });
    }
    if (extras?.mcpUpstreams) registerMcpUpstreamRoutes(authed, extras.mcpUpstreams, config.server.mcp_upstream_allowlist, extras.invalidation);
    registerProfileRoutes(authed, profileRegistry, profileService, extras?.store, extras?.invalidation, undefined, extras?.credentials);
    registerManifestRoutes(authed, toolRegistry, profileRegistry, config.server);
    if (extras?.store) registerProfileTokenRoutes(authed, extras.store, config.server.token_policy);

    if (extras) {
      registerPolicyRoutes(authed, policyTools, extras.policyStore, extras.cliProfiles, () => profileRegistry.getAllProfiles().map(p => p.name));
      registerAuditRoutes(authed, extras.auditBuffer);
      registerUsageRoutes(authed, extras.toolMetrics);
      if (extras.approvalService) {
        registerApprovalRoutes(authed, extras.approvalService, config.server.consent.enabled ? config.server.consent.origin : undefined, skillReviews);
      }
      if (extras.mcpReviews) registerMcpReviewRoutes(authed, extras.mcpReviews);
      if (extras.outsideText) registerOutsideTextRoutes(authed, extras.outsideText);
      if (extras.dockwatch) registerDockwatchRoutes(authed, extras.dockwatch);
      if (extras.pushStore) {
        registerPushRoutes(authed, extras.pushStore, extras.pushNotifier);
      }
    }
  });

  // WebUI — login route is unauthenticated (post sets the cookie); the
  // dashboard pages enforce session via cookie inside the route. Mounted at
  // the root level so /admin/login is reachable.
  if (extras) {
    registerWebUiRoutes(app, {
      expectedToken: adminToken,
      tokenEnv: config.server.admin_token_env,
      tokens: adminTokens,
      autheliaBypassSecret: given(process.env['SPLICEDOCK_AUTHELIA_SECRET']),
      sessionHours: config.server.admin_session_hours,
      snapshot: async () => {
        const policies = await Promise.all(
          [...toolRegistry.byConfigName().values()].map(async (e) => ({
            ...(await extras.policyStore.view(e.config.name)),
            driver: e.driver,
            source: e.source,
            ...(e.config.description ? { description: e.config.description } : {}),
          })),
        );
        const recent_denies = await extras.auditBuffer.recentCluster(50, { decision: 'deny' });
        const metricsList = extras.toolMetrics.list().map(m => ({
          tool: m.tool, total: m.total, allow: m.allow, deny: m.deny,
          // 24 hourly buckets covering the last 24h — feeds the dashboard
          // sparkline and the "calls 24h" KPI.
          buckets_24h: m.buckets_1h,
        }));
        return { policies, recent_denies, metrics: metricsList };
      },
      detail: async (tool, profileParam) => {
        const cfg = policyTools.get(tool);
        if (!cfg) return null;
        const profiles = profileRegistry.getAllProfiles().map(p => p.name).sort();
        const profile = profileParam && profiles.includes(profileParam) ? profileParam : null;
        const view = await extras.policyStore.view(cfg.name, profile ?? undefined);
        const profile_override = profile ? await extras.policyStore.getProfileOverride(tool, profile) : null;
        const m = extras.toolMetrics.get(tool);
        const recent = await extras.auditBuffer.recentCluster(20, { tool });
        return {
          view, profiles, profile, profile_override, takes_argv: cfg.type === 'cli_passthrough',
          ...(cfg.description ? { description: cfg.description } : {}),
          metric: m ? {
            total: m.total, allow: m.allow, deny: m.deny,
            rule_denies: m.rule_denies, buckets_1h: m.buckets_1h,
          } : null,
          recent,
        };
      },
      auditList: async (limit) => extras.auditBuffer.recentCluster(limit),
      metricsList: async () => extras.toolMetrics.list().map(m => ({
        tool: m.tool, total: m.total, allow: m.allow, deny: m.deny,
        rule_denies: m.rule_denies, last_ts: m.last_ts, buckets_24h: m.buckets_1h,
      })),
      metricsHourly: () => extras.toolMetrics.hourlyHistory(),
      skillsStatus: extras.skillsStatus,
      ...(extras.dockwatch ? { dockwatch: extras.dockwatch } : {}),
      ...(extras.mcpReviews ? { mcpReviews: extras.mcpReviews } : {}),
      ...(extras.outsideText ? { outsideText: extras.outsideText } : {}),
      ...(extras.featureToggles ? { featureToggles: extras.featureToggles } : {}),
      ...(extras.featureSecrets ? { featureSecrets: extras.featureSecrets } : {}),
      ...(extras.scanPolicy ? { scanPolicy: extras.scanPolicy } : {}),
      ...(extras.dockwatchPolicies ? { dockwatchPolicies: extras.dockwatchPolicies } : {}),
      ...(extras.dockwatchSources ? { dockwatchSources: extras.dockwatchSources } : {}),
      ...(extras.store
        ? {
            pendingToolProposals: async () =>
              (await extras.store!.listToolProposals({ status: 'pending', limit: 25 })).map(rowToToolProposalView),
          }
        : {}),
      skillsCatalog: extras.skillsCatalog,
      skillUsage: extras.skillUsage,
      skillLinks: extras.skillLinks,
      refreshSkills: extras.refreshSkills,
      skillsUpload: extras.skillsUpload,
      skillsContents: extras.skillsContents,
      skillsWithdraw: extras.skillsWithdraw,
      invalidation: extras.invalidation,
      grantsEnabled: extras.approvalService?.grants.enabled,
      approvalsList: extras.approvalService
        ? async (status) => {
            const rows = (await extras.approvalService!.list({ status:status==='grant'?undefined:status, limit: 200 })).filter(r=>status!=='grant' || r.consent_method==='grant');
            const views = skillReviews === undefined
              ? new Map<string, SkillReviewView>()
              : await skillReviews.forApprovals(rows.filter(r => r.tool === 'skill_review').map(r => r.id));
            return rows.map(r => ({
              id: r.id,
              tool: r.tool,
              argv: r.argv,
              rule: r.rule,
              matched: r.matched,
              status: r.status,
              requested_at: r.requested_at,
              expires_at: r.expires_at,
              profile: r.profile,
              cwd: r.cwd,
              approval_context: r.approval_context,
              level: r.level,
              consent_method: r.consent_method,
              skill_review: views.get(r.id) ?? null,
            }));
          }
        : undefined,
      approvalDetail: extras.approvalService
        ? async (id) => {
            const row = await extras.approvalService!.get(id);
            if (row === null) return null;
            const views = skillReviews === undefined
              ? new Map<string, SkillReviewView>()
              : await skillReviews.forApprovals([row.id]);
            return { ...row, skill_review: views.get(row.id) ?? null };
          }
        : undefined,
    });
  }

  return app;
}
