import type { ReplayProjectionRepository } from './contracts/outbound/replay-projection.js';
import type { CallGuard } from './services/mcp-guard/call-guard.js';
import type { ChangeLock } from './services/mcp-guard/change-lock.js';
import type { AdmissionService } from './services/mcp-guard/admission.js';
import { createServer, type Server } from 'node:http';
import type { McpProxyToolConfig, SplicedockConfig } from './config/types.js';
import { createMcpExpressApp } from './services/mcp/adapters/express/server.js';
import type { SplicedockStore } from './services/database/adapters/store.js';
import { hashProfileToken } from './services/authentication/base.js';
import type { PrometheusMetrics } from './services/metrics/adapters/prometheus/index.js';
import type { ProfileService } from './services/profiles/base.js';
import type { CredentialBroker } from './services/secrets/base.js';
import type { TraceReview } from './services/code-mode/trace-review.js';
import type { ArgsGuard, ArgsGuardOutcome } from './services/policy/args/guard.js';
import type { ToolRegistry } from './services/tools/registry.js';
import type { ToolCallObserver } from './services/tools/hooks.js';
import type { PodResolver } from './services/upstreams/adapters/dns/pods.js';
import { logger } from './common/logger.js';
import type { ProfileAccess } from './services/profiles/base.js';
import type { SkillsConfig } from './config/types.js';
import { createFsSkillSource } from './services/skills/adapters/fs/index.js';
import { createBundledSkillSource } from './services/skills/adapters/bundled/dockwatch-authoring.js';
import type { SkillScanOutcome } from './services/skills/base.js';
import type { SkillReadEvent, SkillUsageRecorder } from './services/skills/usage.js';
import type { SkillHintsPort } from './services/skills/hints/service.js';
import { createUpstreamSkillSource } from './services/skills/adapters/upstream/index.js';
import {
  SkillRegistry,
  createCompositeSkillSource,
  createPatientSkillSource,
  selectSkillUpstreams,
  type CompositeSkillSourceChild,
  type SkillRejection,
  type SkillReviewNeeded,
  type SkillRegistryOptions,
  type SkillScanOptions,
  type SkillSource,
  type SkillReviewStore,
  type SemanticReview,
} from './services/skills/base.js';
import type { ScanPolicy } from './services/skills/scan-policy/index.js';
import type { UpstreamSkillClient } from './contracts/outbound/upstreams/skills.js';
import { registerSkillsBuiltinTools } from './services/mcp/adapters/express/tools/skills-builtin.js';

/** One upstream MCP server the skills catalog can proxy, keyed by tool name. */
export interface SkillUpstream {
  readonly name: string;
  readonly client: UpstreamSkillClient;
}

/** Review scanner wiring supplied by the composition root. */
export interface SkillReviewWiring {
  scan: SkillScanOptions;
  reviewStore: SkillReviewStore;
  onReviewNeeded: SkillReviewNeeded;
  /** Required when `scan.semantic` is on; built at the composition root. */
  semanticReview?: SemanticReview;
  /** Audit/metrics hook for scanner hold-backs. */
  onScanOutcome?: (event: SkillScanOutcome) => void;
  /** Operator scan policy (custom rules, judge criteria, exemptions); absent = shipped rules only. */
  scanPolicy?: { current(): Promise<ScanPolicy> };
  /** Lists of malicious packages, repositories and hosts to compare the skills with (ADR 0020). */
  threatLists?: SkillRegistryOptions['threatLists'];
}

export interface McpDeps {
  readonly config: SplicedockConfig;
  readonly profileService: ProfileService;
  readonly toolRegistry: ToolRegistry;
  readonly proxyConfigs: McpProxyToolConfig[];
  readonly podResolver: PodResolver;
  readonly metrics: PrometheusMetrics;
  readonly store: SplicedockStore;
  readonly credentials: CredentialBroker;
  readonly argsGuard: ArgsGuard;
  readonly codeModeGate?: (code: string) => Promise<ArgsGuardOutcome>;
  readonly traceReview?: TraceReview;
  readonly skills?: SkillRegistry;
  /** Counts SKILL.md reads; absent when skills are off. */
  readonly skillUsage?: SkillUsageRecorder;
  /** ADR 0019 discovery hints; absent when skills are off. */
  readonly skillHints?: SkillHintsPort;
  /** MCP Guard admission for lazily connected remote upstreams. */
  readonly guard?: AdmissionService;
  readonly callGuard?: CallGuard;
  readonly changeLock?: ChangeLock;
  readonly sensitiveNamespaces?: readonly string[];
  readonly replayProjections?: ReplayProjectionRepository;
  readonly onToolCall?: ToolCallObserver;
}

/** Longest a catalog scan waits for the skills of one upstream. One that failed is asked again after the same time. */
const UPSTREAM_SKILLS_PATIENCE_MS = 10_000;
/** Longest pause before an upstream that keeps failing is asked for its skills again. */
const UPSTREAM_SKILLS_MAX_PAUSE_MS = 600_000;

/** Wrap a source so each scan first clears that upstream's stale refusals. */
function trackedSource(source: SkillSource, onScan: () => void): SkillSource {
  return {
    scan: async () => {
      onScan();
      return source.scan();
    },
    readFile: (skillPath, filePath) => source.readFile(skillPath, filePath),
    listDir: (skillPath, dirPath) => source.listDir(skillPath, dirPath),
  };
}

/**
 * Build the skills catalog the MCP server serves. Returns undefined when
 * `skills.enabled` is false, so the caller passes no registry and the server
 * keeps its pre-skills capabilities and tools (ADR 0012). After building, every
 * skill the registry refused is logged once with enough detail to fix it.
 *
 * With `skills.upstreams` set, the filesystem catalog is composed with one
 * namespaced source per opted-in upstream: paths gain a `<upstream>/` prefix, so
 * an upstream skill reads as `skill://<upstream>/<path>/SKILL.md`. An upstream
 * that is unreachable at scan time is logged and skipped, never fatal, and asked
 * again later; one that is slow is added when it has answered.
 */
export async function buildSkillRegistry(
  config: SkillsConfig,
  upstreams: readonly SkillUpstream[] = [],
  review?: SkillReviewWiring,
  options?: { readonly bundled?: boolean; readonly upstreamPatienceMs?: number },
): Promise<SkillRegistry | undefined> {
  if (!config.enabled) return undefined;
  const patience = options?.upstreamPatienceMs ?? UPSTREAM_SKILLS_PATIENCE_MS;

  const setting = config.upstreams ?? false;
  const selected = new Set(selectSkillUpstreams(setting, upstreams.map((upstream) => upstream.name)));
  // A local skill over its file or byte cap is refused by the adapter before
  // the registry sees it; keep it as a rejection so the operator is told.
  let fsRejections: SkillRejection[] = [];
  const fsSource = trackedSource(createFsSkillSource({
    roots: config.dirs,
    maxFiles: config.maxFiles,
    maxTotalBytes: config.maxTotalBytes,
    ...(config.import.dir === undefined ? {} : { importDir: config.import.dir }),
    ...(config.learn.dir === undefined ? {} : { learnDir: config.learn.dir }),
    onSkip: (skillPath, reason) => {
      fsRejections = [...fsRejections, {
        path: skillPath,
        reason,
        message: `filesystem source skipped a skill: ${reason}`,
      }];
    },
  }), () => { fsRejections = []; });

  const children: CompositeSkillSourceChild[] = [
    { namespace: null, source: fsSource, label: 'filesystem' },
  ];
  if (options?.bundled === true) {
    children.push({
      namespace: 'splicedock',
      source: createBundledSkillSource(),
      label: 'bundled:splicedock',
    });
  }
  const rejectionsByUpstream = new Map<string, SkillRejection[]>();
  // Until the registry exists, the second scan at startup takes the late answer.
  const catalog: { current?: SkillRegistry } = {};
  const takeLateAnswer = (): void => {
    void catalog.current?.refresh({ collect: true }).catch((err: unknown) => {
      logger.warn('skill rescan failed', { error: err instanceof Error ? err.message : String(err) });
    });
  };

  for (const upstream of upstreams) {
    if (!selected.has(upstream.name)) continue;
    const source = createUpstreamSkillSource({
      client: upstream.client,
      maxFiles: config.maxFiles,
      maxTotalBytes: config.maxTotalBytes,
      onSkip: (skillPath, reason) => {
        const list = rejectionsByUpstream.get(upstream.name) ?? [];
        list.push({
          path: `${upstream.name}/${skillPath}`,
          reason,
          message: `upstream '${upstream.name}' skipped a skill: ${reason}`,
        });
        rejectionsByUpstream.set(upstream.name, list);
      },
    });
    children.push({
      namespace: upstream.name,
      source: createPatientSkillSource(
        trackedSource(source, () => rejectionsByUpstream.delete(upstream.name)),
        { patienceMs: patience, maxPauseMs: UPSTREAM_SKILLS_MAX_PAUSE_MS, onLate: takeLateAnswer },
      ),
      label: `upstream:${upstream.name}`,
    });
  }

  const composed = children.length > 1;
  const source = composed
    ? createCompositeSkillSource(children, (label, err) => {
        logger.warn('skill source unavailable, skipping', {
          source: label,
          error: err instanceof Error ? err.message : String(err),
        });
      })
    : fsSource;

  const registry = await SkillRegistry.create({
    source,
    maxFiles: config.maxFiles,
    maxTotalBytes: config.maxTotalBytes,
    ttlMs: config.ttlMs,
    extraRejections: () => [...fsRejections, ...[...rejectionsByUpstream.values()].flat()],
    ...(review === undefined
      ? {}
      : { scan: review.scan, reviewStore: review.reviewStore, onReviewNeeded: review.onReviewNeeded,
          ...(review.onScanOutcome === undefined ? {} : { onScanOutcome: review.onScanOutcome }),
          ...(review.scanPolicy === undefined ? {} : { scanPolicy: review.scanPolicy }),
          ...(review.threatLists === undefined ? {} : { threatLists: review.threatLists }),
          // The start does not wait for the model: main.ts refreshes the catalog again right after it.
          ...(review.semanticReview === undefined ? {} : { semanticReview: review.semanticReview, semanticReviewLater: true }) }),
  });
  catalog.current = registry;
  for (const rejection of registry.rejections) {
    logger.warn('skill rejected at startup', {
      skill_path: rejection.path,
      ...(rejection.uri === undefined ? {} : { skill_uri: rejection.uri }),
      reason: rejection.reason,
      // Not `message`: that key would overwrite the log line's own message.
      detail: rejection.message,
      ...(rejection.fileCount === undefined ? {} : { file_count: rejection.fileCount }),
      ...(rejection.byteCount === undefined ? {} : { byte_count: rejection.byteCount }),
    });
  }
  return registry;
}

/**
 * Install (or remove, when skills are off) the `skills__list` / `skills__get` /
 * `skills__read` / `skills__bundle` fallback tools, gated by each caller profile's skill globs. The tools share
 * the same registry and gating as the resource path. `maxResponseBytes` (config
 * `skills.maxResponseBytes`) caps one `skills__read` / `skills__bundle` response on the wire.
 */
export function installSkillsBuiltinTools(
  registry: SkillRegistry | undefined,
  profileAccess: ProfileAccess,
  maxResponseBytes?: number,
  usage?: { record(event: SkillReadEvent): void },
): void {
  registerSkillsBuiltinTools(
    registry === undefined
      ? undefined
      : {
          registry,
          ...(maxResponseBytes === undefined ? {} : { maxResponseBytes }),
          ...(usage === undefined ? {} : { usage }),
          profileGlobs: (profile) =>
            profile === undefined ? undefined : profileAccess.getSkillsForProfile?.(profile),
        },
  );
}

/** The MCP SSE entry adapter. Not listening yet: the caller starts it once
 *  the catalog and the policy and approval hooks are ready. */
export function createMcpServer(deps: McpDeps): Server {
  const { config, store } = deps;
  const app = createMcpExpressApp(
    deps.profileService,
    deps.toolRegistry,
    new Map(), // shared map is empty; drivers are allocated per-session
    config.server.cli_whitelist,
    {
      proxyConfigs: deps.proxyConfigs,
      resolver: deps.podResolver,
      metrics: deps.metrics,
      requireProfileToken: config.server.require_profile_token,
      maxBodyBytes: config.server.max_request_bytes,
      // A `Authorization: Bearer <profile-token>` binds the session to that
      // token's profile; `?profile=` is then ignored. Unknown bearer -> 401.
      lookupProfileByToken: rawToken => store.findProfileByToken(hashProfileToken(rawToken), Date.now()),
      credentials: deps.credentials,
      argsGuard: deps.argsGuard,
      codeModeGate: deps.codeModeGate,
      traceReview: deps.traceReview,
      skills: deps.skills,
      skillUsage: deps.skillUsage,
      skillHints: deps.skillHints,
      guard: deps.guard,
      callGuard: deps.callGuard,
      changeLock: deps.changeLock,
      sensitiveNamespaces: deps.sensitiveNamespaces,
      replayProjections: deps.replayProjections,
      onToolCall: deps.onToolCall,
    },
  );
  return createServer(app);
}
