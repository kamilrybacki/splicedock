// Built-in MCP tools for safe agent-assisted SpliceDock runtime tool authoring.
//
// Security invariants enforced here (cannot be bypassed by the calling agent):
// 1. Explicit profile opt-in: requires `tool_authoring__*` (or specific tool name) on the
//    profile; a blanket `*` wildcard does NOT grant access to tool authoring tools.
// 2. Draft-only lifecycle: agents NEVER activate tools, NEVER alter profiles, NEVER overwrite
//    existing tools or MCP upstreams. Every proposal is stored as `pending` for human review.
// 3. Zero secret access: literal secrets AND `env:`/`vault:` references are refused; agents
//    only declare `auth_requirement` hints so the human operator fills secrets in Admin UI.
// 4. Rate-limited proposals (5/hour per caller) + hard pending-queue cap (10).

import type { CompatibilityCallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { logger } from '../../../../../common/logger.js';
import { currentCaller } from '../../../../../common/request/context.js';
import type { ToolProposalRepository } from '../../../../../contracts/outbound/repositories.js';
import {
  createToolProposal,
  MAX_PENDING_PROPOSALS,
  rowToToolProposalView,
  validateToolProposal,
  type ToolProposalValidatorDeps,
} from '../../../../tools/adapters/proposals.js';
import { registerBuiltinTool, unregisterBuiltinTool, type BuiltinProfileAccess, type BuiltinTool } from './builtin.js';

export const TOOL_AUTHORING_LIST_TOOL = 'tool_authoring__list_tools';
export const TOOL_AUTHORING_VALIDATE_TOOL = 'tool_authoring__validate_tool';
export const TOOL_AUTHORING_PROPOSE_TOOL = 'tool_authoring__propose_tool';

const ALL_TOOLS = [
  TOOL_AUTHORING_LIST_TOOL,
  TOOL_AUTHORING_VALIDATE_TOOL,
  TOOL_AUTHORING_PROPOSE_TOOL,
] as const;

const PROPOSE_LIMIT_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;
const WILDCARD_PROBE = '__splicedock_tool_authoring_wildcard_probe__';

export interface ToolAuthoringBuiltinDeps extends ToolProposalValidatorDeps {
  readonly proposals: ToolProposalRepository;
  readonly now?: () => number;
}

const okJson = (data: unknown): CompatibilityCallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
});

const errJson = (data: unknown): CompatibilityCallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  isError: true,
});

function callerKey(): string {
  const c = currentCaller();
  if (!c) return 'agent:unknown';
  return `agent:${c.profile ?? 'default'}:${c.agent ?? 'unknown'}`;
}

function createRateLimiter(limit: number, windowMs: number, now: () => number): (key: string) => boolean {
  const hits = new Map<string, number[]>();
  return (key: string): boolean => {
    const t = now();
    const prev = (hits.get(key) ?? []).filter((ts) => t - ts < windowMs);
    if (prev.length >= limit) {
      hits.set(key, prev);
      return false;
    }
    prev.push(t);
    hits.set(key, prev);
    return true;
  };
}

/** Explicit opt-in only: a blanket `*` wildcard must NOT grant tool-authoring rights. */
function explicitToolAllowed(access: BuiltinProfileAccess, toolName: string): boolean {
  return access.isToolAllowed(toolName) && !access.isToolAllowed(WILDCARD_PROBE);
}

function makeTool(
  def: Tool,
  call: BuiltinTool['call'],
): BuiltinTool {
  return {
    def,
    listPosition: 'tail',
    availableFor: (access: BuiltinProfileAccess) => explicitToolAllowed(access, def.name),
    call,
  };
}

const AUTH_REQUIREMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['type', 'hint'],
  properties: {
    type: { type: 'string', enum: ['none', 'bearer', 'basic', 'header'] },
    headerName: { type: 'string', description: 'Required when type is "header", e.g. "X-Api-Key".' },
    hint: { type: 'string', description: 'Human description of the credential (NEVER put env:/vault: refs or tokens).' },
  },
};

export function registerToolAuthoringBuiltinTools(deps: ToolAuthoringBuiltinDeps): () => void {
  const now = deps.now ?? Date.now;
  const allowPropose = createRateLimiter(PROPOSE_LIMIT_PER_HOUR, HOUR_MS, now);

  const listTool = makeTool(
    {
      name: TOOL_AUTHORING_LIST_TOOL,
      description:
        'List existing SpliceDock tool IDs, MCP upstreams, allowed CLI whitelist commands, allowed MCP upstream host patterns, and pending tool proposals (read-only, no secrets exposed).',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    async () => {
      const existingTools = deps.toolRegistry
        .getAllTools()
        .map((t) => ({ id: t.id, driver: t.driver, source: t.source }))
        .sort((a, b) => a.id.localeCompare(b.id));
      const mcpUpstreams = (deps.mcpUpstreams?.list() ?? [])
        .map((u) => ({ name: u.config.name, source: u.source, transport: u.config.transport }))
        .sort((a, b) => a.name.localeCompare(b.name));
      const pendingRows = await deps.proposals.listToolProposals({ status: 'pending', limit: MAX_PENDING_PROPOSALS });
      const pendingProposals = pendingRows.map((row) => {
        const v = rowToToolProposalView(row);
        return {
          id: v.id,
          toolId: v.toolId,
          driver: v.driver,
          status: v.status,
          requiresAuth: v.authRequirement !== null,
          matchingProfiles: v.matchingProfiles,
          createdAt: v.createdAt,
        };
      });
      return okJson({
        tools: existingTools,
        mcpUpstreams,
        cliWhitelist: [...(deps.cliWhitelist ?? [])],
        mcpUpstreamAllowlist: [...(deps.mcpUpstreamAllowlist ?? [])],
        pendingProposals,
        maxPendingProposals: MAX_PENDING_PROPOSALS,
      });
    },
  );

  const validateTool = makeTool(
    {
      name: TOOL_AUTHORING_VALIDATE_TOOL,
      description:
        'Statically validate a proposed SpliceDock runtime tool (http, mcp_proxy, or cli) without saving. Checks Zod schema, SSRF guard, secret hygiene (refuses tokens and env:/vault: refs), allowlists, prompt-injection scan, and matching profiles.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['config'],
        properties: {
          config: { type: 'object', description: 'Tool configuration object (http, mcp_proxy, or cli) with auth set to none.' },
          auth_requirement: AUTH_REQUIREMENT_SCHEMA,
          rationale: { type: 'string', description: 'Short explanation of why this tool is needed (max 1000 chars).' },
        },
      },
    },
    async (args) => {
      const res = validateToolProposal(
        {
          config: args['config'],
          authRequirement: args['auth_requirement'],
          rationale: args['rationale'],
        },
        deps,
      );
      if (!res.ok) {
        return errJson({
          valid: false,
          errors: res.errors,
          warnings: res.warnings,
          findings: res.findings,
        });
      }
      return okJson({
        valid: true,
        toolId: res.toolId,
        driver: res.driver,
        sanitizedConfig: res.sanitizedConfig,
        authRequirement: res.authRequirement,
        matchingProfiles: res.matchingProfiles,
        findings: res.findings,
        warnings: res.warnings,
      });
    },
  );

  const proposeTool = makeTool(
    {
      name: TOOL_AUTHORING_PROPOSE_TOOL,
      description:
        'Submit a new SpliceDock runtime tool (http, mcp_proxy, or cli) as an INACTIVE pending draft for human approval in Admin UI. Never activates the tool, never modifies profiles, never accepts credentials or env:/vault: refs.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['config'],
        properties: {
          config: { type: 'object', description: 'Tool configuration object (http, mcp_proxy, or cli) with auth set to none.' },
          auth_requirement: AUTH_REQUIREMENT_SCHEMA,
          rationale: { type: 'string', description: 'Short explanation of why this tool is needed for the operator.' },
        },
      },
    },
    async (args) => {
      const actor = callerKey();
      if (!allowPropose(actor)) {
        return errJson({
          error: 'rate_limited',
          message: `Rate limit exceeded: at most ${PROPOSE_LIMIT_PER_HOUR} tool proposals per hour per caller.`,
        });
      }
      const res = await createToolProposal(
        {
          config: args['config'],
          authRequirement: args['auth_requirement'],
          rationale: args['rationale'],
        },
        actor,
        deps.proposals,
        deps,
        now,
      );
      if (!res.ok) {
        logger.warn('tool_authoring proposal refused', { actor, code: res.code, errors: res.errors });
        return errJson({
          error: res.code,
          errors: res.errors,
          ...(res.findings && res.findings.length > 0 ? { findings: res.findings } : {}),
        });
      }
      logger.info('tool_authoring proposal created', {
        actor,
        id: res.proposal.id,
        toolId: res.proposal.toolId,
        driver: res.proposal.driver,
        requiresAuth: res.proposal.authRequirement !== null,
        matchingProfiles: res.proposal.matchingProfiles,
      });
      return okJson({
        proposed: true,
        id: res.proposal.id,
        toolId: res.proposal.toolId,
        driver: res.proposal.driver,
        status: 'pending',
        activated: false,
        requiresOperatorCredentials: res.proposal.authRequirement !== null,
        matchingProfiles: res.proposal.matchingProfiles,
        findings: res.proposal.findings,
        warnings: res.warnings,
        reviewUrl: '/admin/tools',
        wizardUrl: `/admin/tools/new?proposal=${encodeURIComponent(res.proposal.id)}`,
        note: res.proposal.authRequirement
          ? 'Saved as an inactive pending draft. The operator must open wizardUrl in Admin UI to review and supply env:/vault: credentials.'
          : 'Saved as an inactive pending draft. The operator can review and approve or open it in the Add Tool wizard at /admin/tools.',
      });
    },
  );

  for (const t of [listTool, validateTool, proposeTool]) {
    registerBuiltinTool(t);
  }

  return () => {
    for (const name of ALL_TOOLS) unregisterBuiltinTool(name);
  };
}
