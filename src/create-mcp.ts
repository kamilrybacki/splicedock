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
import type { PodResolver } from './services/upstreams/adapters/dns/pods.js';
import { logger } from './common/logger.js';
import type { ProfileAccess } from './services/profiles/base.js';
import type { SkillsConfig } from './config/types.js';
import { createFsSkillSource } from './services/skills/adapters/fs/index.js';
import { SkillRegistry } from './services/skills/base.js';
import { registerSkillsBuiltinTools } from './services/mcp/adapters/express/tools/skills-builtin.js';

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
}

/**
 * Build the skills catalog the MCP server serves. Returns undefined when
 * `skills.enabled` is false, so the caller passes no registry and the server
 * keeps its pre-skills capabilities and tools (ADR 0012). After building, every
 * skill the registry refused is logged once with enough detail to fix it.
 */
export async function buildSkillRegistry(config: SkillsConfig): Promise<SkillRegistry | undefined> {
  if (!config.enabled) return undefined;
  const source = createFsSkillSource({
    roots: config.dirs,
    maxFiles: config.maxFiles,
    maxTotalBytes: config.maxTotalBytes,
  });
  const registry = await SkillRegistry.create({
    source,
    maxFiles: config.maxFiles,
    maxTotalBytes: config.maxTotalBytes,
    ttlMs: config.ttlMs,
  });
  for (const rejection of registry.rejections) {
    logger.warn('skill rejected at startup', {
      skill_path: rejection.path,
      ...(rejection.uri === undefined ? {} : { skill_uri: rejection.uri }),
      reason: rejection.reason,
      message: rejection.message,
      ...(rejection.fileCount === undefined ? {} : { file_count: rejection.fileCount }),
      ...(rejection.byteCount === undefined ? {} : { byte_count: rejection.byteCount }),
    });
  }
  return registry;
}

/**
 * Install (or remove, when skills are off) the `skills__list` / `skills__get`
 * fallback tools, gated by each caller profile's skill globs. The tools share
 * the same registry and gating as the resource path.
 */
export function installSkillsBuiltinTools(
  registry: SkillRegistry | undefined,
  profileAccess: ProfileAccess,
): void {
  registerSkillsBuiltinTools(
    registry === undefined
      ? undefined
      : {
          registry,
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
      // A `Authorization: Bearer <profile-token>` binds the session to that
      // token's profile; `?profile=` is then ignored. Unknown bearer -> 401.
      lookupProfileByToken: rawToken => store.findProfileByToken(hashProfileToken(rawToken), Date.now()),
      credentials: deps.credentials,
      argsGuard: deps.argsGuard,
      codeModeGate: deps.codeModeGate,
      traceReview: deps.traceReview,
      skills: deps.skills,
    },
  );
  return createServer(app);
}
