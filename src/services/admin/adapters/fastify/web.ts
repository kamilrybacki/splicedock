import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { renderAutomaticApprovals } from './web/pages/approvals/automatic.js';
// Admin WebUI — routing wiring only. HTML generation lives in ./web/* modules.
// Routes: GET/POST /admin/login, POST /admin/logout, GET /admin/,
//         GET /admin/tools, GET /admin/tools/new, GET /admin/tools/:name,
//         GET /admin/monitor, GET /admin/approvals[/:id], GET /admin/config,
//         GET /admin/dockwatch (feed health),
//         GET /admin/skills, POST /admin/skills/refresh (Rescan; CSRF header + rate limit),
//         POST /admin/skills/upload (only registered when skills.upload.enabled; CSRF + rate limit)
// GET /admin/metrics (hourly detail). Legacy redirects: /admin/audit -> /admin/monitor;
//         /admin/swipe -> /admin/approvals; /admin/profiles -> /admin/config
// PWA (no session, no user data): GET /admin/manifest.webmanifest,
//         GET /admin/sw.js, GET /admin/icon-<size>.png

import type { FastifyInstance } from 'fastify';
import { buildSessionCtx, verifyBypassSecret, setSessionCookie, clearSessionCookie, requireSession, readCookie } from './web/session.js';
import { ADMIN_SESSION_COOKIE, AUTHELIA_HEADER, CSRF_HEADER } from './auth.js';
import { logger } from '../../../../common/logger.js';
import { renderPage } from './web/layout.js';
import { registerSourcesEditorRoutes } from './web/sources/editor-routes.js';
import { renderLoginPage } from './web/pages/login.js';
import { renderToolsPage } from './web/pages/tools.js';
import { renderOverviewPage } from './web/pages/overview.js';
import type { OverviewSkills } from './web/pages/overview-skills.js';
import { renderToolDetail } from './web/pages/tools/detail/index.js';
import { renderToolNewPage } from './web/pages/tool-new.js';
import { renderMonitorPage, parseDecisionFilter } from './web/pages/monitor.js';
import { renderMetricsPage } from './web/pages/metrics.js';
import { renderConfigPage } from './web/pages/config.js';
import { renderGuardSettingsPage } from './web/pages/guard-settings.js';
import { renderSkillsPage } from './web/pages/skills.js';
import { parseDockwatchTab, renderDockwatchPage, type DockwatchPageChange, type DockwatchPageChanges, type DockwatchPagePassage, type DockwatchPageReview, type GuardSwitches, type DockwatchPageState, type DockwatchPoliciesSection } from './web/pages/dockwatch.js';
import { registerSkillsUploadRoute } from './web/skills-upload-route.js';
import { registerSkillsContentsRoutes } from './web/skills-contents-route.js';
import { registerFeatureToggleRoute } from './web/features-route.js';
import { registerDockwatchReviewRoute } from './web/dockwatch-reviews-route.js';
import { registerOutsideTextRoute } from './web/outside-text-route.js';
import { COUNTED_DAYS, type OutsideTextView } from './web/pages/outside-text.js';
import { registerSecretRoutes } from './web/secrets-route.js';
import { registerDockwatchPolicyRoutes } from './web/dockwatch-policy-route.js';
import { registerDockwatchSourcesRoutes } from './web/dockwatch-sources-route.js';
import type { CustomSourcesView } from './web/pages/dockwatch-sources.js';
import { registerScanPolicyRoutes } from './web/scan-policy-route.js';
import { registerSkillsWithdrawRoute } from './web/skills-withdraw-route.js';
import { escapeHtml } from './web/components.js';
import { pageHead, panel } from './web/ui.js';
import { renderApprovalsPage, renderApprovalDetail } from './web/pages/approvals.js';
import { MANIFEST, SERVICE_WORKER, ICON_SIZES, renderIconPng } from './web/pwa.js';
import type { CodeModePolicyView, FeatureSecretsPort, FeatureToggleView, FeatureTogglesPort, McpGuardPolicyView, ScanPolicyView, SkillLinkView, SkillUsageView, SkillsCatalog, WebUiOptions } from './web/types.js';

const EVENT_LOG_LIMIT = 100;
/** How long after a sign-in the sign-in page may still say that the browser dropped the session. */
const SIGNED_IN_MARKER_MS = 10_000;

const isKind = (kind: unknown): boolean => kind === undefined || kind === 'prompt';

function isPassage(value: unknown): value is DockwatchPagePassage {
  const passage = value as DockwatchPagePassage | null;
  return typeof passage === 'object' && typeof passage?.tool === 'string' && isKind(passage.kind) && typeof passage.passage === 'string' && typeof passage.marked === 'boolean'
    && (passage.order === undefined || typeof passage.order === 'string') && (passage.more === undefined || Number.isFinite(passage.more));
}

function isChange(value: unknown): value is DockwatchPageChange {
  const change = value as DockwatchPageChange | null;
  return typeof change === 'object' && typeof change?.tool === 'string' && isKind(change.kind) && ['new', 'changed', 'removed'].includes(change.state)
    && (change.parts === undefined || (Array.isArray(change.parts) && change.parts.every((part) => typeof part === 'string')))
    && (change.gone === undefined || typeof change.gone === 'string');
}

function toChanges(value: unknown): DockwatchPageChanges | undefined {
  const changes = value as DockwatchPageChanges | null | undefined;
  if (typeof changes !== 'object' || changes === null || !Array.isArray(changes.tools)) return undefined;
  if (![changes.since, changes.added, changes.changed, changes.removed, changes.withText].every(Number.isFinite)) return undefined;
  return { ...changes, tools: changes.tools.filter(isChange) };
}

/** What the page shows of the findings of a review. */
function shownFindings(findingsJson: string | null): Pick<DockwatchPageReview, 'reasons' | 'readFirst' | 'changes'> {
  try {
    const { reasons, readFirst, changes } = JSON.parse(findingsJson ?? '{}') as { reasons?: unknown; readFirst?: unknown; changes?: unknown };
    const compared = toChanges(changes);
    return {
      reasons: Array.isArray(reasons) ? reasons.filter((r): r is string => typeof r === 'string') : [],
      readFirst: Array.isArray(readFirst) ? readFirst.filter(isPassage) : [],
      ...(compared ? { changes: compared } : {}),
    };
  } catch {
    return { reasons: [] };
  }
}

/** What the Guard switches mean for the page. The keys mirror services/runtime-settings (admin must not import it). */
function guardSwitches(features: readonly FeatureToggleView[]): GuardSwitches | undefined {
  const find = (key: string): FeatureToggleView | undefined => features.find((f) => f.key === key);
  const guard = find('mcp_guard.enabled');
  if (!guard) return undefined;
  const isOn = (key: string): boolean => find(key)?.enabled !== false;
  const feeds = features.filter((f) => f.key.startsWith('dockwatch.feed.'));
  const running = guard.available && guard.enabled;
  return {
    guard: !running ? 'off' : isOn('mcp_guard.blocking') ? 'on' : 'audit',
    feedsBlock: isOn('dockwatch.blocking'),
    allFeedsOff: feeds.length > 0 && feeds.every((f) => !f.enabled),
  };
}

function toPageReview(r: { subjectKey: string; subjectDigest: string; findingsDigest: string; findingsJson: string | null; createdAt: number }): DockwatchPageReview {
  return { subjectKey: r.subjectKey, subjectDigest: r.subjectDigest, findingsDigest: r.findingsDigest, ...shownFindings(r.findingsJson), since: r.createdAt };
}

export function registerWebUiRoutes(app: FastifyInstance, opts: WebUiOptions): void {
  const authCtx = buildSessionCtx(opts);
  let editorBundle: Promise<string> | undefined;
  // Short addresses and old bookmarks: authenticate first so unauthenticated users still land on login.
  const aliases: ReadonlyArray<[string, string]> = [
    ['/', '/admin/'],
    ['/admin', '/admin/'],
    ['/admin/profiles', '/admin/config'],
    ['/admin/swipe', '/admin/approvals'],
    ['/admin/centralize', '/admin/tools'],
    ['/admin/guard', '/admin/dockwatch'],
  ];
  for (const [from, to] of aliases) {
    app.get(from, async (req, reply) => {
      if (!requireSession(req, reply, authCtx)) return;
      reply.redirect(to);
    });
  }
  app.get('/admin/profiles-editor.js', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    editorBundle ??= build({ entryPoints: [fileURLToPath(new URL('./web/profiles/editor/main.' + (import.meta.url.endsWith('.ts') ? 'ts' : 'js'), import.meta.url))], bundle: true, write: false, platform: 'browser', format: 'iife', minify: true }).then(result => result.outputFiles[0].text).catch(error => { editorBundle = undefined; throw error; });
    return reply.type('application/javascript').send(await editorBundle);
  });
  registerSourcesEditorRoutes(app, authCtx);

  app.get<{ Querystring: { signed_in?: string } }>('/admin/login', async (req, reply) => {
    if (opts.autheliaBypassSecret) {
      const bypass = req.headers[AUTHELIA_HEADER];
      if (typeof bypass === 'string' && verifyBypassSecret(bypass, opts.autheliaBypassSecret)) {
        setSessionCookie(reply, opts.expectedToken, authCtx.sessionHours);
        reply.redirect('/admin/');
        return;
      }
    }
    const { signed_in: signedIn } = req.query;
    if (signedIn !== undefined && authCtx.tokens.identify(readCookie(req, ADMIN_SESSION_COOKIE) ?? '')) {
      reply.redirect('/admin/');
      return;
    }
    // The address keeps the marker, also when the user goes on to the HTTPS one, so it counts only for a moment.
    const justNow = Math.abs(Date.now() - Number(signedIn)) < SIGNED_IN_MARKER_MS;
    reply.type('text/html').send(renderLoginPage({ tokenEnv: opts.tokenEnv, notKept: justNow }));
  });

  // Tight per-IP throttle on the credential endpoint. The app-level
  // @fastify/rate-limit cap (120/min) is too permissive for password guessing.
  // If @fastify/rate-limit is not registered, this config object is silently
  // ignored — the global limit still applies as a fallback.
  app.post<{ Body: { token?: string } }>('/admin/login', {
    config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const submitted = (req.body && typeof req.body.token === 'string') ? req.body.token : '';
    if (!authCtx.tokens.identify(submitted)) {
      reply.type('text/html').code(401).send(renderLoginPage({ tokenEnv: opts.tokenEnv, error: true }));
      return;
    }
    setSessionCookie(reply, submitted, authCtx.sessionHours);
    // Not straight to /admin/: a browser that dropped the cookie would land on an empty form without a reason.
    reply.redirect(`/admin/login?signed_in=${Date.now()}`);
  });

  app.post('/admin/logout', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    if (!req.headers[CSRF_HEADER]) {
      reply.code(403).send({ error: { code: 'csrf', message: 'Missing CSRF header' } });
      return;
    }
    clearSessionCookie(reply);
    reply.redirect('/admin/login');
  });

  // Pending approvals feed the nav badge on every page; null = service not wired
  // or unavailable (degraded, never fatal for page rendering).
  async function pendingRows() {
    if (!opts.approvalsList) return null;
    try { return await opts.approvalsList('pending'); } catch { return null; }
  }
  async function pendingCount(): Promise<number> {
    return (await pendingRows())?.length ?? 0;
  }
  async function heldReviewCount(): Promise<number> {
    if (!opts.mcpReviews) return 0;
    try { return (await opts.mcpReviews.listPending()).length; } catch { return 0; }
  }

  /** Per-skill reads; undefined (never throws) when the usage lookup fails. */
  async function skillUsage(): Promise<ReadonlyMap<string, SkillUsageView> | undefined> {
    if (!opts.skillUsage) return undefined;
    try {
      return await opts.skillUsage.stats();
    } catch (error) {
      logger.warn('skill usage unavailable', { error: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  }
  /** Hint links per skill; undefined (never throws) when off or failing. */
  async function skillLinks(): Promise<ReadonlyMap<string, readonly SkillLinkView[]> | undefined> {
    if (!opts.skillLinks) return undefined;
    try {
      return await opts.skillLinks.links();
    } catch (error) {
      logger.warn('skill links unavailable', { error: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  }
  /** Skills that live in the writable root; none (never throws) when withdrawing is off or the lookup fails. */
  async function withdrawableSkills(): Promise<ReadonlySet<string>> {
    if (!opts.skillsWithdraw) return new Set();
    try {
      return new Set(await opts.skillsWithdraw.withdrawable());
    } catch (error) {
      logger.warn('withdrawable skills unavailable', { error: error instanceof Error ? error.message : String(error) });
      return new Set();
    }
  }
  /** Overview block; null when skills are not wired or the catalog failed. */
  async function skillsOverview(): Promise<OverviewSkills | null> {
    if (!opts.skillsCatalog) return null;
    try {
      const catalog = await opts.skillsCatalog();
      if (!catalog.enabled) return null;
      return { served: catalog.served.length, usage: await skillUsage() };
    } catch (error) {
      logger.warn('skills catalog unavailable', { error: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  app.get('/admin/', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    const [{ policies, recent_denies, metrics }, recent, pending] = await Promise.all([
      opts.snapshot(), opts.auditList(8), pendingRows(),
    ]);
    const body = renderOverviewPage({
      toolNames: policies.map((p) => p.tool),
      metrics,
      recent,
      recentDenies: recent_denies,
      pending,
      skills: await skillsOverview(),
    });
    const heldCount = await heldReviewCount();
    reply.type('text/html').send(renderPage({ title: 'Overview', navKey: 'overview', body, pendingCount: pending?.length ?? 0, dockwatchHeldCount: heldCount }));
  });

  app.get('/admin/tools', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    const [{ policies, recent_denies, metrics }, pending_approvals_count, heldCount, proposals] = await Promise.all([
      opts.snapshot(),
      pendingCount(),
      heldReviewCount(),
      opts.pendingToolProposals ? opts.pendingToolProposals().catch(() => []) : Promise.resolve([]),
    ]);
    reply.type('text/html').send(
      renderPage({
        title: 'Tools · Centralize',
        navKey: 'centralize',
        subKey: 'tools',
        body: renderToolsPage({ policies, recent_denies, metrics, pending_approvals_count, proposals }),
        pendingCount: pending_approvals_count,
        dockwatchHeldCount: heldCount,
      }),
    );
  });

  app.get('/admin/tools/new', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    const [pending, heldCount] = await Promise.all([pendingCount(), heldReviewCount()]);
    reply.type('text/html').send(renderPage({ title: 'Add tool · Centralize', navKey: 'centralize', subKey: 'tools', body: renderToolNewPage(), pendingCount: pending, dockwatchHeldCount: heldCount }));
  });

  app.get<{ Params: { name: string }; Querystring: { profile?: string } }>('/admin/tools/:name', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    const [d, count, heldCount] = await Promise.all([opts.detail(req.params.name, req.query.profile || undefined), pendingCount(), heldReviewCount()]);
    if (!d) { reply.code(404).type('text/html').send(renderPage({ title: '404', navKey: 'centralize', subKey: 'tools', body: notice('Tool not found', `No tool named ${escapeHtml(req.params.name)} is registered.`, '/admin/tools', 'All tools'), pendingCount: count, dockwatchHeldCount: heldCount })); return; }
    reply.type('text/html').send(renderPage({ title: d.view.tool as string, navKey: 'centralize', subKey: 'tools', body: renderToolDetail({ tool: req.params.name, takesArgv: d.takes_argv, ...(d.description ? { description: d.description } : {}), view: d.view, profiles: d.profiles, profile: d.profile, profile_override: d.profile_override, metric: d.metric, recent: d.recent }), pendingCount: count, dockwatchHeldCount: heldCount }));
  });

  app.get<{ Querystring: { decision?: string } }>('/admin/audit', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    const decision = parseDecisionFilter(req.query.decision);
    reply.redirect(decision ? `/admin/monitor?decision=${decision}` : '/admin/monitor');
  });

  app.get('/admin/metrics', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    const [raw, count, heldCount] = await Promise.all([opts.metricsList(), pendingCount(), heldReviewCount()]);
    const metrics = raw.map((m) => ({ ...m, last_ts: m.last_ts ?? 0 }));
    const hourly = opts.metricsHourly?.() ?? null;
    reply.type('text/html').send(renderPage({ title: 'Metrics · Audit', navKey: 'audit', subKey: 'metrics', body: `<div class="legacy-ui">${renderMetricsPage({ metrics, ...(hourly ? { hourly } : {}) })}</div>`, pendingCount: count, dockwatchHeldCount: heldCount }));
  });

  app.get<{ Querystring: { tool?: string; decision?: string } }>('/admin/monitor', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    const [entries, raw, count, heldCount] = await Promise.all([opts.auditList(200), opts.metricsList(), pendingCount(), heldReviewCount()]);
    const tools = Array.from(new Set(entries.map((e) => e.tool)));
    const metrics = raw.map((m) => ({ ...m, last_ts: m.last_ts ?? 0 }));
    reply.type('text/html').send(renderPage({ title: 'Activity · Audit', navKey: 'audit', subKey: 'activity', body: renderMonitorPage({ entries, tools, metrics, initialTool: typeof req.query.tool === 'string' ? req.query.tool.slice(0, 200) : undefined, initialDecision: parseDecisionFilter(req.query.decision) }), pendingCount: count, dockwatchHeldCount: heldCount }));
  });

  app.get('/admin/guard/settings', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    let features: Awaited<ReturnType<FeatureTogglesPort['list']>> | undefined;
    try {
      features = await opts.featureToggles?.list();
    } catch (error) {
      logger.warn('feature toggles unavailable', { error: error instanceof Error ? error.message : String(error) });
    }
    let secrets: Awaited<ReturnType<FeatureSecretsPort['list']>> | undefined;
    try {
      secrets = await opts.featureSecrets?.list();
    } catch (error) {
      logger.warn('feature secrets unavailable', { error: error instanceof Error ? error.message : String(error) });
    }
    let judge: ScanPolicyView | undefined;
    try {
      judge = await opts.scanPolicy?.get();
    } catch (error) {
      logger.warn('scan policy unavailable for guard settings', { error: error instanceof Error ? error.message : String(error) });
    }
    const [pending, heldCount] = await Promise.all([pendingCount(), heldReviewCount()]);
    reply.type('text/html').send(renderPage({
      title: 'Guard settings · Guard',
      navKey: 'guard',
      subKey: 'guard-settings',
      body: renderGuardSettingsPage({ ...(features ? { features } : {}), ...(secrets ? { secrets } : {}), ...(judge ? { judge } : {}) }),
      pendingCount: pending,
      dockwatchHeldCount: heldCount,
    }));
  });

  app.get('/admin/config', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    const [pending, heldCount] = await Promise.all([pendingCount(), heldReviewCount()]);
    reply.type('text/html').send(renderPage({
      title: 'Settings',
      navKey: 'settings',
      body: renderConfigPage({}),
      pendingCount: pending,
      dockwatchHeldCount: heldCount,
    }));
  });

  app.get<{ Querystring: { tab?: string } }>('/admin/dockwatch', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    const activeTab = parseDockwatchTab(req.query.tab);
    let state: DockwatchPageState = { kind: 'not_configured' };
    if (opts.dockwatch) {
      try {
        state = { kind: 'ok', maxAgeMs: opts.dockwatch.maxAgeMs, now: Date.now(), sources: await opts.dockwatch.sources() };
        if (opts.dockwatch.events) {
          try {
            state = { ...state, events: await opts.dockwatch.events(EVENT_LOG_LIMIT) };
          } catch (error) {
            logger.warn('dockwatch event log unavailable', { error: error instanceof Error ? error.message : String(error) });
            state = { ...state, eventsError: true };
          }
        }
      } catch (error) {
        logger.warn('dockwatch status unavailable', { error: error instanceof Error ? error.message : String(error) });
        state = { kind: 'error', message: 'Could not read Dockwatch status.' };
      }
    }
    if (state.kind === 'ok' && opts.mcpReviews) {
      try {
        state = { ...state, reviews: (await opts.mcpReviews.listPending()).map(toPageReview) };
      } catch (error) {
        logger.warn('dockwatch approval queue unavailable', { error: error instanceof Error ? error.message : String(error) });
        state = { ...state, reviewsError: true };
      }
    }
    if (state.kind === 'ok' && opts.featureToggles) {
      try {
        const features = await opts.featureToggles.list();
        const switches = guardSwitches(features);
        if (features.some((f) => f.key === 'dockwatch.enforcement' && !f.enabled)) state = { kind: 'disabled' };
        else if (switches) state = { ...state, switches };
      } catch (error) {
        logger.warn('feature toggles unavailable', { error: error instanceof Error ? error.message : String(error) });
      }
    }
    let scan: { view?: ScanPolicyView; unavailable?: boolean } | undefined;
    if (opts.scanPolicy) {
      try {
        scan = { view: await opts.scanPolicy.get() };
      } catch (error) {
        logger.warn('skill scan policy unavailable', { error: error instanceof Error ? error.message : String(error) });
        scan = { unavailable: true };
      }
    }
    let policies: DockwatchPoliciesSection | undefined;
    if (opts.dockwatchPolicies) {
      let mcp: { view?: McpGuardPolicyView; unavailable?: boolean };
      try {
        mcp = { view: await opts.dockwatchPolicies.mcp.get() };
      } catch (error) {
        logger.warn('mcp guard policy unavailable', { error: error instanceof Error ? error.message : String(error) });
        mcp = { unavailable: true };
      }
      let codeMode: { view?: CodeModePolicyView; unavailable?: boolean };
      try {
        codeMode = { view: await opts.dockwatchPolicies.codeMode.get() };
      } catch (error) {
        logger.warn('code mode policy unavailable', { error: error instanceof Error ? error.message : String(error) });
        codeMode = { unavailable: true };
      }
      policies = { mcp, codeMode };
    }
    let customSources: CustomSourcesView | undefined;
    if (opts.dockwatchSources) {
      try {
        customSources = { sources: await opts.dockwatchSources.list(), template: opts.dockwatchSources.template(), polling: opts.dockwatchSources.polling !== false };
      } catch (error) {
        logger.warn('custom dockwatch sources unavailable', { error: error instanceof Error ? error.message : String(error) });
        customSources = { unavailable: true };
      }
    }
    let outsideText: { view?: OutsideTextView; now: number } | undefined;
    if (opts.outsideText) {
      outsideText = { now: Date.now() };
      try {
        const [mode, counts, servers] = await Promise.all([opts.outsideText.mode(), opts.outsideText.counts(COUNTED_DAYS), opts.outsideText.servers()]);
        outsideText = { ...outsideText, view: { mode, counts, servers } };
      } catch (error) {
        logger.warn('tools that change something unavailable', { error: error instanceof Error ? error.message : String(error) });
      }
    }
    const heldCount = state.kind === 'ok' && state.reviews ? state.reviews.length : await heldReviewCount();
    reply.type('text/html').send(renderPage({
      title: 'Protections · Guard',
      navKey: 'guard',
      subKey: 'protections',
      body: renderDockwatchPage(state, scan, policies, customSources, activeTab, outsideText),
      pendingCount: await pendingCount(),
      dockwatchHeldCount: heldCount,
    }));
  });

  app.get('/admin/skills', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    let catalog: SkillsCatalog | undefined;
    try {
      catalog = await opts.skillsCatalog?.();
    } catch (error) {
      logger.warn('skills catalog unavailable', { error: error instanceof Error ? error.message : String(error) });
    }
    const [usage, links, withdraw, pending, heldCount] = await Promise.all([
      catalog?.enabled ? skillUsage() : Promise.resolve(undefined),
      catalog?.enabled ? skillLinks() : Promise.resolve(undefined),
      withdrawableSkills(),
      pendingCount(),
      heldReviewCount(),
    ]);
    reply.type('text/html').send(renderPage({
      title: 'Skills · Centralize',
      navKey: 'centralize',
      subKey: 'skills',
      body: renderSkillsPage({ ...(catalog ? { catalog } : {}), ...(usage ? { usage } : {}), ...(links ? { links } : {}), ...(opts.skillsContents ? { contents: true } : {}), withdraw, ...(opts.skillsUpload ? { upload: opts.skillsUpload.limits } : {}) }),
      pendingCount: pending,
      dockwatchHeldCount: heldCount,
    }));
  });

  app.post('/admin/skills/refresh', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    if (!req.headers[CSRF_HEADER]) {
      reply.code(403).send({ error: { code: 'csrf', message: 'Missing CSRF header' } });
      return;
    }
    if (!opts.refreshSkills) {
      reply.code(503).send({ ok: false, error: { code: 'skills_unavailable', message: 'Skills are not enabled' } });
      return;
    }
    const cookieToken = readCookie(req, ADMIN_SESSION_COOKIE);
    const actor = (cookieToken ? authCtx.tokens.identify(cookieToken) : null) ?? 'authelia';
    logger.info('Skills rescan requested', { actor });
    let result;
    try {
      result = await opts.refreshSkills();
    } catch (error) {
      logger.error('Skills rescan failed', { actor, error: error instanceof Error ? error.message : String(error) });
      reply.code(500).send({ ok: false, error: { code: 'refresh_failed', message: 'Skill rescan failed' } });
      return;
    }
    try {
      await opts.invalidation?.publish('skills');
    } catch (error) {
      logger.warn('Skills rescan: invalidation publish failed', { error: error instanceof Error ? error.message : String(error) });
    }
    reply.send({ ok: true, count: result.count, rejections: result.rejections });
  });

  registerDockwatchReviewRoute(app, authCtx, opts.mcpReviews);
  if (opts.outsideText) registerOutsideTextRoute(app, authCtx, opts.outsideText);
  if (opts.featureToggles) registerFeatureToggleRoute(app, authCtx, opts.featureToggles);
  if (opts.featureSecrets) registerSecretRoutes(app, authCtx, opts.featureSecrets);
  if (opts.scanPolicy) registerScanPolicyRoutes(app, authCtx, opts.scanPolicy);
  if (opts.dockwatchPolicies) registerDockwatchPolicyRoutes(app, authCtx, opts.dockwatchPolicies);
  if (opts.dockwatchSources) registerDockwatchSourcesRoutes(app, authCtx, opts.dockwatchSources);
  if (opts.skillsUpload) registerSkillsUploadRoute(app, opts, authCtx, opts.skillsUpload);
  if (opts.skillsContents) registerSkillsContentsRoutes(app, authCtx, opts.skillsContents);
  if (opts.skillsWithdraw) registerSkillsWithdrawRoute(app, opts, authCtx, opts.skillsWithdraw);

  app.get<{ Querystring: { status?: string; id?: string } }>('/admin/approvals', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    const heldCount = await heldReviewCount();
    if (!opts.approvalsList) { reply.code(503).type('text/html').send(renderPage({ title: 'Approvals · Guard', navKey: 'guard', subKey: 'approvals', body: notice('Approvals not enabled', 'No approval service is wired in this splicedock instance.'), dockwatchHeldCount: heldCount })); return; }
    const activeTab = (req.query.status && ['pending','approved','rejected','expired','reserved','consumed','failed','all','grant','automatic'].includes(req.query.status)) ? req.query.status : 'pending';
    if (activeTab === 'automatic') {
      reply.type('text/html').send(renderPage({ title: 'Automatic approvals · Guard', navKey: 'guard', subKey: 'automatic', body: renderAutomaticApprovals(), pendingCount: await pendingCount(), dockwatchHeldCount: heldCount }));
      return;
    }
    const [rows, allRows] = await Promise.all([
      opts.approvalsList(activeTab === 'all' ? undefined : activeTab),
      activeTab === 'all' ? Promise.resolve(null) : opts.approvalsList(undefined).catch(() => null),
    ]);
    const pool = allRows ?? rows;
    const counts: Record<string, number> = { all: pool.length };
    let lastDecision: (typeof pool)[number] | null = null;
    for (const r of pool) {
      counts[r.status] = (counts[r.status] ?? 0) + 1;
      if (
        (r.status === 'approved' || r.status === 'rejected') &&
        (!lastDecision || r.requested_at > lastDecision.requested_at)
      ) {
        lastDecision = r;
      }
    }
    const count = counts.pending ?? (activeTab === 'pending' ? rows.length : await pendingCount());
    const selectedId = typeof req.query.id === 'string' ? req.query.id : undefined;
    reply.type('text/html').send(renderPage({ title: 'Approvals · Guard', navKey: 'guard', subKey: 'approvals', body: renderApprovalsPage({ rows, activeTab, selectedId, counts, lastDecision, heldReviews: heldCount }), pendingCount: count, dockwatchHeldCount: heldCount }));
  });

  app.get<{ Params: { id: string } }>('/admin/approvals/:id', async (req, reply) => {
    if (!requireSession(req, reply, authCtx)) return;
    const heldCount = await heldReviewCount();
    if (!opts.approvalDetail) { reply.code(503).type('text/html').send(renderPage({ title: 'Approval · Guard', navKey: 'guard', subKey: 'approvals', body: notice('Approvals not enabled', 'No approval service is wired in this splicedock instance.'), dockwatchHeldCount: heldCount })); return; }
    const [row, count] = await Promise.all([opts.approvalDetail(req.params.id), pendingCount()]);
    if (!row) { reply.code(404).type('text/html').send(renderPage({ title: 'Approval', navKey: 'guard', subKey: 'approvals', body: notice('Approval not found', 'It may have expired or been removed.', '/admin/approvals', 'All approvals'), pendingCount: count, dockwatchHeldCount: heldCount })); return; }
    reply.type('text/html').send(renderPage({ title: `Approval ${row.id} · Guard`, navKey: 'guard', subKey: 'approvals', body: renderApprovalDetail({ row }), pendingCount: count, dockwatchHeldCount: heldCount }));
  });

  const brandAssets = {
    'splicedock-mark.svg': 'image/svg+xml',
    'space-grotesk-latin-400.woff2': 'font/woff2',
    'space-grotesk-latin-ext-400.woff2': 'font/woff2',
    'space-grotesk-latin-500.woff2': 'font/woff2',
    'space-grotesk-latin-ext-500.woff2': 'font/woff2',
    'space-grotesk-latin-700.woff2': 'font/woff2',
    'space-grotesk-latin-ext-700.woff2': 'font/woff2',
    'space-mono-latin-400.woff2': 'font/woff2',
    'space-mono-latin-ext-400.woff2': 'font/woff2',
    'space-mono-latin-700.woff2': 'font/woff2',
    'space-mono-latin-ext-700.woff2': 'font/woff2',
  };
  for (const [file, type] of Object.entries(brandAssets)) {
    const path = new URL('../../../../../docs/web/assets/' + file, import.meta.url);
    let asset: Promise<Buffer> | undefined;
    app.get('/admin/brand/' + file, async (_req, reply) => {
      asset ??= readFile(path).catch((error) => { asset = undefined; throw error; });
      return reply.type(type).header('Cache-Control', 'public, max-age=86400').send(await asset);
    });
  }

  const manifestJson = JSON.stringify(MANIFEST);
  app.get('/admin/manifest.webmanifest', async (_req, reply) => {
    reply.type('application/manifest+json').send(manifestJson);
  });

  app.get('/admin/sw.js', async (_req, reply) => {
    reply.type('application/javascript').header('Cache-Control', 'no-cache').header('Service-Worker-Allowed', '/admin/').send(SERVICE_WORKER);
  });

  const icons = new Map<number, Buffer>();
  app.get<{ Params: { file: string } }>('/admin/:file', async (req, reply) => {
    const m = /^icon-(\d+)\.png$/.exec(req.params.file);
    const size = m ? Number(m[1]) : NaN;
    if (!ICON_SIZES.includes(size)) { reply.code(404).send({ error: { code: 'not_found', message: 'Not found' } }); return; }
    let png = icons.get(size);
    if (!png) { png = renderIconPng(size); icons.set(size, png); }
    reply.type('image/png').header('Cache-Control', 'public, max-age=86400').send(png);
  });
}

/** Error/empty-state body in the redesign style. `html` must already be escaped. */
function notice(title: string, html: string, href?: string, linkText?: string): string {
  const link = href && linkText ? `<a href="${href}" class="mt-3 inline-block font-mono text-xs uppercase text-primary">${escapeHtml(linkText)}</a>` : '';
  return `${pageHead(title)}${panel({ body: `<p class="text-sm text-muted-foreground">${html}</p>${link}` })}`;
}
