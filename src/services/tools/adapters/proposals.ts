// Safe agent-assisted tool proposal validation and lifecycle (http, mcp_proxy, cli).
//
// Security invariants enforced here (cannot be bypassed by the calling agent):
// 1. Draft-only: agents NEVER activate tools, NEVER modify profiles, NEVER overwrite existing tools.
// 2. Zero blind secret refs: agents may NOT pass `env:`/`vault:` credentials or literal secrets.
//    They declare `auth_requirement: { type, headerName?, hint }` so only the human operator fills
//    actual `env:`/`vault:` references in the Add Tool wizard.
// 3. Driver-specific hardening:
//    - http: https:// only, no template placeholders in host/scheme, SSRF guard on host/IP.
//    - mcp_proxy: host must match server.mcp_upstream_allowlist; no result_files path injection, no allow_secrets.
//    - cli: command must be on server.cli_whitelist (and never a shell), no secret-like env vars.
//    - cli_passthrough: always forbidden at runtime.
//    - none may say what it does to the lock for changes after text from outside (`outside_text`, `read_only`).
// 4. Prompt-injection & hygiene scan: descriptions, rationale, params, and args are scanned with
//    the Skill Scan rules; high/critical findings reject the proposal.
// 5. Blast-radius visibility: matchingProfiles reports every profile whose `tools:` globs would
//    automatically match the proposed tool upon operator approval.

import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { minimatch } from 'minimatch';
import { z } from 'zod';
import { toolSchema } from '../../../config/schema.js';
import type { CliToolConfig, HttpToolConfig, McpProxyToolConfig, ToolConfig } from '../../../config/types.js';
import type {
  RuntimeToolDriver,
  ToolProposalRepository,
  ToolProposalRow,
  ToolProposalStatus,
} from '../../../contracts/outbound/repositories.js';
import { isBlockedAddress } from '../../dockwatch-sources/adapters/address-guard.js';
import type { ProfileRegistry } from '../../profiles/registry.js';
import { scanLearnSecrets } from '../../skills/learn-secrets.js';
import { scanSkill, type Finding } from '../../skills/scan/index.js';
import type { McpUpstreamManager } from '../../upstreams/base.js';
import { isUpstreamHostAllowed } from '../../upstreams/mcp/allowlist.js';
import type { ToolRegistry } from '../registry.js';

export const MAX_PROPOSAL_BYTES = 32 * 1024;
export const MAX_PENDING_PROPOSALS = 10;

const IDENT_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const HEADER_NAME_RE = /^[A-Za-z0-9-]{1,64}$/;
const SHELL_COMMANDS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'csh', 'tcsh', 'fish', 'cmd', 'powershell', 'pwsh']);
const SENSITIVE_ENV_RE = /(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|CREDENTIAL|AUTH|COOKIE|SESSION|VAULT|CERT|PEM|BEARER)/i;

export const authRequirementSchema = z
  .object({
    type: z.enum(['none', 'bearer', 'basic', 'header']),
    headerName: z.string().regex(HEADER_NAME_RE, 'headerName must be a valid HTTP header name').optional(),
    hint: z.string().trim().min(1).max(300),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.type === 'header' && !val.headerName) {
      ctx.addIssue({ code: 'custom', path: ['headerName'], message: 'headerName is required when auth_requirement.type is "header"' });
    }
  });

export type ToolAuthRequirement = z.infer<typeof authRequirementSchema>;

export interface ToolProposalFinding {
  readonly ruleId: string;
  readonly severity: Finding['severity'];
  readonly field: string;
  readonly excerpt: string;
}

export interface ToolProposalView {
  readonly id: string;
  readonly toolId: string;
  readonly driver: RuntimeToolDriver;
  readonly status: ToolProposalStatus;
  readonly config: HttpToolConfig | CliToolConfig | McpProxyToolConfig;
  readonly authRequirement: ToolAuthRequirement | null;
  readonly rationale: string | null;
  readonly findings: readonly ToolProposalFinding[];
  readonly matchingProfiles: readonly string[];
  readonly proposedBy: string;
  readonly createdAt: number;
  readonly decidedAt: number | null;
  readonly decidedBy: string | null;
  readonly decisionNote: string | null;
}

export interface ToolProposalValidationResult {
  readonly ok: boolean;
  readonly toolId?: string;
  readonly driver?: RuntimeToolDriver;
  readonly sanitizedConfig?: HttpToolConfig | CliToolConfig | McpProxyToolConfig;
  readonly authRequirement: ToolAuthRequirement | null;
  readonly findings: readonly ToolProposalFinding[];
  readonly matchingProfiles: readonly string[];
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

export interface ToolProposalValidatorDeps {
  readonly toolRegistry: ToolRegistry;
  readonly profileRegistry: ProfileRegistry;
  readonly mcpUpstreams?: McpUpstreamManager;
  readonly cliWhitelist?: readonly string[];
  readonly mcpUpstreamAllowlist?: readonly string[];
}

export interface ToolProposalInput {
  readonly config: unknown;
  readonly authRequirement?: unknown;
  readonly rationale?: unknown;
}

function buildToolId(cfg: HttpToolConfig | CliToolConfig | McpProxyToolConfig): string {
  return cfg.type === 'mcp_proxy' ? cfg.name : `${cfg.namespace}__${cfg.name}`;
}

function checkHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  const schemeIdx = trimmed.indexOf('://');
  if (schemeIdx === -1) return 'url: must start with https://';
  const scheme = trimmed.slice(0, schemeIdx).toLowerCase();
  if (scheme !== 'https') return 'url: only https:// endpoints are allowed in agent tool proposals';
  const rest = trimmed.slice(schemeIdx + 3);
  const slashIdx = rest.search(/[/?#]/);
  const authority = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
  if (authority.includes('{') || authority.includes('}')) {
    return 'url: template placeholders ({...}) are forbidden in the host/authority (SSRF guard)';
  }
  const sample = trimmed.replace(/\{[^{}]+\}/g, 'sample');
  let u: URL;
  try {
    u = new URL(sample);
  } catch {
    return 'url: invalid URL';
  }
  if (u.protocol !== 'https:') return 'url: only https:// endpoints are allowed';
  if (u.username !== '' || u.password !== '') {
    return 'url: embedded credentials are forbidden (declare auth_requirement instead)';
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === 'metadata.google.internal' ||
    /\.(?:localhost|local|internal|lan|home\.arpa)$/.test(host)
  ) {
    return 'url: internal hostname is blocked by SSRF guard';
  }
  if (isIP(host) !== 0 && isBlockedAddress(host)) {
    return 'url: private, loopback, or metadata IP address is blocked by SSRF guard';
  }
  if (isIP(host) === 0 && !host.includes('.')) {
    return 'url: single-label internal hostname is blocked by SSRF guard';
  }
  return null;
}

function containsSecretRef(value: unknown): boolean {
  if (typeof value === 'string') return /^(?:env|vault):/i.test(value.trim());
  if (Array.isArray(value)) return value.some(containsSecretRef);
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some(containsSecretRef);
  }
  return false;
}

function collectScannableText(
  cfg: HttpToolConfig | CliToolConfig | McpProxyToolConfig,
  rationale: string | null,
  authReq: ToolAuthRequirement | null,
): Array<{ field: string; text: string }> {
  const parts: Array<{ field: string; text: string }> = [];
  if (cfg.description) parts.push({ field: 'description', text: cfg.description });
  if (rationale) parts.push({ field: 'rationale', text: rationale });
  if (authReq?.hint) parts.push({ field: 'auth_requirement.hint', text: authReq.hint });
  if (cfg.type === 'http') {
    parts.push({ field: 'url', text: cfg.url });
    for (const p of cfg.params) {
      parts.push({ field: `params.${p.name}`, text: `${p.name} ${p.default ?? ''}` });
    }
  } else if (cfg.type === 'cli') {
    if (cfg.args.length > 0) parts.push({ field: 'args', text: cfg.args.join(' ') });
    for (const p of cfg.params) {
      parts.push({ field: `params.${p.name}`, text: `${p.name} ${p.default ?? ''}` });
    }
  }
  return parts;
}

function scanFields(parts: ReadonlyArray<{ field: string; text: string }>): ToolProposalFinding[] {
  const out: ToolProposalFinding[] = [];
  const enc = new TextEncoder();
  for (const part of parts) {
    const res = scanSkill([{ path: part.field, bytes: enc.encode(part.text) }]);
    for (const f of res.findings) {
      out.push({
        ruleId: f.ruleId,
        severity: f.severity,
        field: f.file,
        excerpt: f.excerpt,
      });
    }
  }
  return out;
}

function findMatchingProfiles(
  profileRegistry: ProfileRegistry,
  driver: RuntimeToolDriver,
  toolId: string,
): string[] {
  const probe = driver === 'mcp_proxy' ? `${toolId}__example` : toolId;
  return profileRegistry
    .getAllProfiles()
    .filter((p) => p.tools.some((pattern) => minimatch(probe, pattern)))
    .map((p) => p.name)
    .sort();
}

export function validateToolProposal(
  input: ToolProposalInput,
  deps: ToolProposalValidatorDeps,
): ToolProposalValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (input.config === null || input.config === undefined || typeof input.config !== 'object' || Array.isArray(input.config)) {
    return {
      ok: false,
      authRequirement: null,
      findings: [],
      matchingProfiles: [],
      errors: ['config: must be a JSON object describing an http, mcp_proxy, or cli tool'],
      warnings: [],
    };
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(input);
  } catch {
    return {
      ok: false,
      authRequirement: null,
      findings: [],
      matchingProfiles: [],
      errors: ['proposal: must be JSON-serialisable'],
      warnings: [],
    };
  }
  if (Buffer.byteLength(serialized, 'utf8') > MAX_PROPOSAL_BYTES) {
    return {
      ok: false,
      authRequirement: null,
      findings: [],
      matchingProfiles: [],
      errors: [`proposal: exceeds ${MAX_PROPOSAL_BYTES} byte limit`],
      warnings: [],
    };
  }

  // Hard secret refusal across the entire proposal payload (never echoing matched secret text).
  const secretScan = scanLearnSecrets([{ path: 'proposal.json', bytes: new TextEncoder().encode(serialized) }]);
  for (const hit of secretScan.hard) {
    errors.push(
      `Hardcoded secret detected (${hit.ruleId}) — never put tokens, passwords, or keys in a proposal. Use auth_requirement to describe what credential the operator should configure.`,
    );
  }

  // Rationale check.
  let rationale: string | null = null;
  if (input.rationale !== undefined && input.rationale !== null) {
    if (typeof input.rationale !== 'string') {
      errors.push('rationale: must be a string');
    } else {
      const trimmed = input.rationale.trim();
      if (trimmed.length > 1000) errors.push('rationale: must be at most 1000 characters');
      else if (trimmed.length > 0) rationale = trimmed;
    }
  }

  // Optional auth_requirement check (placeholder only — never secret refs).
  let authRequirement: ToolAuthRequirement | null = null;
  if (input.authRequirement !== undefined && input.authRequirement !== null) {
    const parsedReq = authRequirementSchema.safeParse(input.authRequirement);
    if (!parsedReq.success) {
      for (const issue of parsedReq.error.issues) {
        errors.push(`auth_requirement.${issue.path.join('.') || '_'}: ${issue.message}`);
      }
    } else if (containsSecretRef(parsedReq.data)) {
      errors.push('auth_requirement: do not pass env: or vault: references — describe the credential in human terms so the operator selects the secret in Admin UI');
    } else if (parsedReq.data.type !== 'none') {
      authRequirement = parsedReq.data;
    }
  }

  // Reject any auth config with credentials or env:/vault: references before Zod parsing.
  const rawObj = input.config as Record<string, unknown>;
  const rawType = rawObj['type'];
  if (rawType === 'cli_passthrough') {
    errors.push('type: cli_passthrough tools cannot be proposed at runtime — they must be declared in splicedock.yaml');
  } else if (rawType !== 'http' && rawType !== 'cli' && rawType !== 'mcp_proxy') {
    errors.push('type: must be one of "http", "mcp_proxy", or "cli"');
  }

  const rawAuth = rawObj['auth'];
  if (rawAuth !== undefined) {
    const isNone = rawAuth === 'none' || (typeof rawAuth === 'object' && rawAuth !== null && (rawAuth as Record<string, unknown>)['type'] === 'none');
    if (!isNone) {
      errors.push(
        'config.auth: agents cannot supply auth credentials or env:/vault: references directly. Set config.auth to { type: "none" } (or omit it) and declare auth_requirement so the operator fills credentials in Admin UI.',
      );
    }
  }
  if (containsSecretRef(rawObj)) {
    errors.push('config: env:/vault: references are forbidden in agent proposals — only the operator may bind secret references in Admin UI');
  }

  if (errors.length > 0) {
    return { ok: false, authRequirement, findings: [], matchingProfiles: [], errors, warnings };
  }

  const parsed = toolSchema.safeParse(input.config);
  if (!parsed.success) {
    return {
      ok: false,
      authRequirement,
      findings: [],
      matchingProfiles: [],
      errors: parsed.error.issues.map((i) => `config.${i.path.join('.') || '_'}: ${i.message}`),
      warnings,
    };
  }

  const cfg = parsed.data as ToolConfig;
  if (cfg.type === 'cli_passthrough') {
    return {
      ok: false,
      authRequirement,
      findings: [],
      matchingProfiles: [],
      errors: ['type: cli_passthrough tools cannot be proposed at runtime'],
      warnings,
    };
  }

  for (const key of ['outside_text', 'read_only'] as const) {
    if (key in cfg) errors.push(`config.${key}: only an operator can say this about a tool, not an agent proposal`);
  }

  // Driver-specific security checks.
  if (cfg.type === 'http') {
    if (!IDENT_RE.test(cfg.namespace)) errors.push('config.namespace: must match /^[a-z0-9][a-z0-9_-]{0,63}$/');
    if (!IDENT_RE.test(cfg.name)) errors.push('config.name: must match /^[a-z0-9][a-z0-9_-]{0,63}$/');
    const urlErr = checkHttpUrl(cfg.url);
    if (urlErr) errors.push(urlErr);
    if (cfg.method !== 'GET') {
      warnings.push(`Mutating HTTP method (${cfg.method}) — verify target endpoint and side effects carefully before approving.`);
    }
  } else if (cfg.type === 'mcp_proxy') {
    if (!IDENT_RE.test(cfg.name)) errors.push('config.name: must match /^[a-z0-9][a-z0-9_-]{0,63}$/');
    if (cfg.result_files !== undefined) {
      errors.push('config.result_files: filesystem output paths cannot be set in agent proposals');
    }
    if (cfg.allow_secrets !== undefined) {
      errors.push('config.allow_secrets: only an operator can let secrets through, not an agent proposal');
    }
    const allowlist = deps.mcpUpstreamAllowlist ?? [];
    if (!isUpstreamHostAllowed(cfg.service_dns, allowlist)) {
      errors.push(
        `config.service_dns: host '${cfg.service_dns}' is not in server.mcp_upstream_allowlist — operator must allowlist it in splicedock.yaml first`,
      );
    }
  } else if (cfg.type === 'cli') {
    if (!IDENT_RE.test(cfg.namespace)) errors.push('config.namespace: must match /^[a-z0-9][a-z0-9_-]{0,63}$/');
    if (!IDENT_RE.test(cfg.name)) errors.push('config.name: must match /^[a-z0-9][a-z0-9_-]{0,63}$/');
    if (SHELL_COMMANDS.has(cfg.command.toLowerCase())) {
      errors.push(`config.command: shell interpreter '${cfg.command}' is forbidden in agent tool proposals`);
    }
    const wl = deps.cliWhitelist ?? [];
    if (wl.length === 0) {
      errors.push('config.command: cli proposals are disabled because server.cli_whitelist is empty');
    } else if (!wl.includes(cfg.command)) {
      errors.push(`config.command: '${cfg.command}' is not in server.cli_whitelist (${wl.join(', ')})`);
    }
    for (const envName of cfg.env) {
      if (SENSITIVE_ENV_RE.test(envName)) {
        errors.push(`config.env: sensitive env var '${envName}' cannot be requested by an agent proposal — operator must add secret env vars manually in Admin UI`);
      }
    }
    warnings.push('Fixed CLI command — review every argument template before approving.');
  }

  const toolId = buildToolId(cfg);

  // Never allow overwriting existing tools or upstreams.
  if (cfg.type === 'mcp_proxy') {
    if (deps.mcpUpstreams?.has(cfg.name)) {
      errors.push(`conflict: MCP upstream '${cfg.name}' already exists (agent proposals cannot overwrite existing upstreams)`);
    }
  } else {
    if (deps.toolRegistry.getTool(toolId)) {
      errors.push(`conflict: tool '${toolId}' already exists (agent proposals cannot overwrite existing tools)`);
    }
  }

  // Prompt injection / dangerous content scan on human-facing strings.
  const findings = scanFields(collectScannableText(cfg, rationale, authRequirement));
  const blockingFindings = findings.filter((f) => f.severity === 'critical' || f.severity === 'high');
  if (blockingFindings.length > 0) {
    errors.push(
      `security scan refused proposal: ${blockingFindings.map((f) => `${f.ruleId} in ${f.field}`).join(', ')}`,
    );
  }

  const matchingProfiles = findMatchingProfiles(deps.profileRegistry, cfg.type, toolId);
  if (matchingProfiles.length > 0) {
    warnings.push(
      `Profiles with matching tool globs (${matchingProfiles.join(', ')}) will automatically gain access once approved.`,
    );
  }
  if (authRequirement) {
    warnings.push(
      `Requires ${authRequirement.type} credential (${authRequirement.hint}) — operator must open this draft in the Add Tool wizard and supply env:/vault: references.`,
    );
  }

  const sanitizedConfig: HttpToolConfig | CliToolConfig | McpProxyToolConfig =
    cfg.type === 'cli'
      ? { ...cfg, auth: 'none' }
      : { ...cfg, auth: { type: 'none' } };

  return {
    ok: errors.length === 0,
    toolId,
    driver: cfg.type,
    sanitizedConfig,
    authRequirement,
    findings,
    matchingProfiles,
    errors,
    warnings,
  };
}

export function rowToToolProposalView(row: ToolProposalRow): ToolProposalView {
  const config = JSON.parse(row.proposal_json) as HttpToolConfig | CliToolConfig | McpProxyToolConfig;
  const authRequirement = row.auth_requirement_json
    ? (JSON.parse(row.auth_requirement_json) as ToolAuthRequirement)
    : null;
  const findings = JSON.parse(row.findings_json) as ToolProposalFinding[];
  const matchingProfiles = JSON.parse(row.matching_profiles_json) as string[];
  return {
    id: row.id,
    toolId: row.tool_id,
    driver: row.driver,
    status: row.status,
    config,
    authRequirement,
    rationale: row.rationale,
    findings,
    matchingProfiles,
    proposedBy: row.proposed_by,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    decidedBy: row.decided_by,
    decisionNote: row.decision_note,
  };
}

export interface CreateProposalResult {
  readonly ok: true;
  readonly proposal: ToolProposalView;
  readonly warnings: readonly string[];
}

export interface CreateProposalError {
  readonly ok: false;
  readonly code: 'validation_error' | 'conflict' | 'queue_full';
  readonly errors: readonly string[];
  readonly findings?: readonly ToolProposalFinding[];
}

export async function createToolProposal(
  input: ToolProposalInput,
  proposedBy: string,
  repo: ToolProposalRepository,
  deps: ToolProposalValidatorDeps,
  now: () => number = Date.now,
): Promise<CreateProposalResult | CreateProposalError> {
  const check = validateToolProposal(input, deps);
  if (!check.ok || !check.sanitizedConfig || !check.toolId || !check.driver) {
    const isConflict = check.errors.some((e) => e.startsWith('conflict:'));
    return {
      ok: false,
      code: isConflict ? 'conflict' : 'validation_error',
      errors: check.errors,
      findings: check.findings,
    };
  }

  const pendingCount = await repo.countPendingToolProposals();
  if (pendingCount >= MAX_PENDING_PROPOSALS) {
    return {
      ok: false,
      code: 'queue_full',
      errors: [`Pending tool proposal queue is full (${pendingCount}/${MAX_PENDING_PROPOSALS}). Wait for an operator to review existing drafts.`],
    };
  }

  if (await repo.hasPendingToolProposal(check.toolId)) {
    return {
      ok: false,
      code: 'conflict',
      errors: [`A pending proposal for '${check.toolId}' already exists.`],
    };
  }

  const rationale = typeof input.rationale === 'string' && input.rationale.trim() ? input.rationale.trim() : null;
  const row = await repo.insertToolProposal({
    id: randomUUID(),
    tool_id: check.toolId,
    driver: check.driver,
    proposal_json: JSON.stringify(check.sanitizedConfig),
    auth_requirement_json: check.authRequirement ? JSON.stringify(check.authRequirement) : null,
    rationale,
    findings_json: JSON.stringify(check.findings),
    matching_profiles_json: JSON.stringify(check.matchingProfiles),
    proposed_by: proposedBy,
    created_at: now(),
  });

  return {
    ok: true,
    proposal: rowToToolProposalView(row),
    warnings: check.warnings,
  };
}
