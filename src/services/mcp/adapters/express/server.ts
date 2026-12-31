import type { CallGuard, CallVerdict, GuardCaller, ReleaseDenial } from '../../../mcp-guard/call-guard.js';
import type { ChangeLock, GuardedCall, ScriptRun } from '../../../mcp-guard/change-lock.js';
import { effectOf } from './effect.js';
import type { AdmissionService } from '../../../mcp-guard/admission.js';
import type { OperationExchange } from '../../../../contracts/outbound/operation/exchange.js';
import { codeModeDef } from '../../../code-mode/base.js';
import { executeCode } from '../../../code-mode/adapters/quickjs/executor.js';
import {
  APPROVAL_WAIT_TOOL, approvalWaitTool, builtinTool, listedBuiltinTools, registerBuiltinTool,
  unregisterBuiltinTool, type ApprovalWaitHandler, type BuiltinTool,
} from './tools/builtin.js';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  Server, createMcpHandler, type AuthInfo, type CallToolResult, type ListToolsResult, type McpRequestContext,
} from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import type { ToolResult } from '../../../../contracts/outbound/tool-result.js';
import type { OnSend } from '../../../../contracts/outbound/on-send.js';
import type { ProfileAccess } from '../../../profiles/base.js';
import type { CredentialBroker } from '../../../secrets/base.js';
import { originOf, type McpToolDef, type ToolRegistry } from '../../../tools/registry.js';
import type { ToolCallObserver } from '../../../tools/hooks.js';
import { withoutNulls } from '../../../tools/params.js';
import { spillResultFiles } from '../../../upstreams/adapters/mcp/result-files.js';
import { McpProxyDriver, proxyDriverKey, usesMintedCredential } from '../../../upstreams/adapters/mcp/driver.js';
import { executeWithPreflight, type ReplayPhase } from '../../../code-mode/preflight.js';
import { projectEntry } from '../../../mcp-guard/projection.js';
import type { Projection, ReplayProjectionRepository } from '../../../../contracts/outbound/replay-projection.js';
import { localPreflightServices } from '../../../code-mode/adapters/http/preflight.js';
import type { TraceReview } from '../../../code-mode/trace-review.js';
import { callHttpTool, httpProblem, type HttpExchange } from '../../../tools/adapters/http/driver.js';
import { callCliTool, cliProblem } from '../../../tools/adapters/cli/static.js';
import { callCliPassthrough, callReviewedCliPassthrough, commandRefusal } from '../../../tools/adapters/cli/passthrough.js';
import { logger } from '../../../../common/logger.js';
import { INVALID_ARGUMENTS, type ArgsGuard, type ArgsGuardOutcome, type ArgsSettle, type CallRefusal } from '../../../policy/args/guard.js';
import { PACKAGE_VERSION } from '../../../../version.js';
import { createQueryFallbackWarner, type ProfileSelectionSource } from './profiles/selection.js';
import { randomUUID } from 'node:crypto';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import type { HttpToolConfig, CliToolConfig, CliPassthroughToolConfig, McpProxyToolConfig } from '../../../../config/types.js';
import type { PodResolver } from '../../../upstreams/adapters/dns/pods.js';
import type { MetricsPort } from '../../../../contracts/outbound/metrics.js';
import { resolveBoundProfile, type ProfileTokenLookup } from '../../base.js';
import { clientLogFields } from './client/info.js';
import { LEGACY_QUERY_TOKEN_ID, currentCaller, runWithCaller } from '../../../../common/request/context.js';
import { UnansweredCallError } from '../../../../common/unanswered.js';
import type { SkillRegistry } from '../../../skills/base.js';
import type { SkillReadEvent } from '../../../skills/usage.js';
import { registerSkillHandlers, SKILLS_CAPABILITY, SKILLS_EXTENSION_ID } from './skills.js';
import { composeInstructions, limitsInstructions, profileHasResultFiles } from './limits-instructions.js';
import { skillsInstructions } from './skills-instructions.js';
import { withPointer } from '../../../skills/hints/pointer.js';
import type { SkillHintsPort } from '../../../skills/hints/service.js';

/** Points the agent at where an operator admits a held upstream (ADR 0017); names no subject or digest. */
const NOT_ADMITTED_HINT = ' — this upstream is held for operator review; an admin approves it in the admin UI under Guard → Protections (/admin/dockwatch).';

const PLACEHOLDER_DENIAL_TEXT = 'Call blocked by MCP Guard: outbound-placeholder. A placeholder such as [secret-1a2b] is not the value: '
  + 'it stands for a secret that was masked, and sending it could overwrite the real one. Leave that field out, or ask the user to set it. '
  + 'To mention it in a text, write <masked>.';

const maskedNote = (count: number): string =>
  `MCP Guard masked ${count} ${count === 1 ? 'secret' : 'secrets'} in this result. A placeholder such as [secret-1a2b] is not the value, so do not send it back in a call.`;

const RELEASE_DENIAL_TEXT: Record<ReleaseDenial, string> = {
  'generation-changed': 'the upstream was re-assessed, or its admission revoked, while the call was in flight',
  'not-admitted': 'the upstream admission was revoked or is waiting for review',
  'evidence-stale': 'the threat evidence behind the admission is no longer current',
  'guard-unavailable': 'MCP Guard could not read its state',
};

/** Whoever retries a write would apply it twice, so this says that the call has run. */
const UNMARKED_TEXT = 'Result withheld by MCP Guard: it can have text that others have written, and the gateway could not write down that you got it. '
  + 'Without that, it could not hold the changes that come after such a text. The call has already reached the tool, so check what it did before you try again.';

/** Why MCP Guard refuses a call: for the audit log, and for the agent. */
function guardDenial(verdict: Exclude<CallVerdict, { allowed: true }>, subject: string): { rule: string; text: string } {
  const { reason, ruleIds } = verdict;
  const rule = ruleIds?.length ? `mcp_guard.${ruleIds[0]}` : reason === 'not-admitted' ? `mcp_guard.not_admitted ${subject}` : `mcp_guard.${reason}`;
  const rules = ruleIds?.length ? ` (${ruleIds.join(', ')})` : '';
  return { rule, text: `Call blocked by MCP Guard: ${reason}${rules}${reason === 'not-admitted' ? NOT_ADMITTED_HINT : ''}` };
}

const failure = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true });

/** Install (or, with undefined, remove) the approvals__wait built-in. */
export function setApprovalWaitHandler(handler: ApprovalWaitHandler | undefined): void {
  if (handler) registerBuiltinTool(approvalWaitTool(handler));
  else unregisterBuiltinTool(APPROVAL_WAIT_TOOL);
}

type DriverMap = Map<string, McpProxyDriver>;

/** One call of a Code Mode run under preflight, simulated (`preview`) or sent (`live`). */
interface PreflightCall {
  readonly phase: ReplayPhase;
  readonly mode: 'observe' | 'enforce';
  readonly exchange: HttpExchange;
  readonly operation: OperationExchange;
  /** Takes the approval a simulated call reserved, to give it back before the real run. */
  readonly hold: (settle: ArgsSettle) => void;
}

/** Strip non-printable and control characters to prevent log injection. */
function sanitizeForLog(value: string): string {
  return value.replace(/[^\x20-\x7E]/g, '');
}

/**
 * Withdraw the tools of any remote mcp_proxy upstream the MCP Guard has not
 * admitted. Without a guard every profile tool stays. One admission check per
 * upstream; a failing check counts as not admitted.
 */
async function admittedTools<T extends { name: string }>(
  profileTools: readonly T[],
  toolRegistry: ToolRegistry | undefined,
  callGuard: CallGuard | undefined,
): Promise<readonly T[]> {
  if (!callGuard) return profileTools;
  const verdicts = new Map<string, boolean>();
  const keep: T[] = [];
  for (const tool of profileTools) {
    const entry = toolRegistry?.getTool(tool.name);
    if (entry?.driver !== 'mcp_proxy') { keep.push(tool); continue; }
    const key = `mcp_proxy:${originOf(entry)}`;
    if (!verdicts.has(key)) verdicts.set(key, await callGuard.isAdmitted(key).catch(() => false));
    if (verdicts.get(key)) keep.push(tool);
  }
  return keep;
}

/**
 * ADR 0019: the ranked instructions block, computed only for an `initialize`
 * request (the only one whose result carries instructions). Any failure or an
 * off toggle yields undefined, which keeps today's plain name list.
 */
async function rankedInstructionsFor(
  options: Pick<McpExpressAppOptions, 'skills' | 'skillHints' | 'callGuard'>,
  profileService: ProfileAccess,
  toolRegistry: ToolRegistry,
  profile: string,
  body: unknown,
): Promise<string | undefined> {
  if (!options.skills || !options.skillHints) return undefined;
  // Instructions ride on `initialize` (2025 era) and `server/discover` (2026-07-28).
  const method = (body as { method?: unknown } | null | undefined)?.method;
  if (method !== 'initialize' && method !== 'server/discover') return undefined;
  try {
    const globs = profileService.getSkillsForProfile?.(profile) ?? [];
    // The same tools tools/list will show: never name a withdrawn upstream's tool.
    const visible = await admittedTools(profileService.getToolsForProfile(profile), toolRegistry, options.callGuard);
    return await options.skillHints.instructions(globs, visible.map((tool) => tool.name));
  } catch (error) {
    logger.warn('skill hints: initialize instructions failed, serving the plain list', {
      profile,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

/**
 * Build a fresh MCP Server for a single SSE connection.
 * A new instance is created per connection to maintain per-session isolation.
 */
export function buildMcpServer(
  profile: string,
  profileService: ProfileAccess,
  proxyDrivers: DriverMap,
  toolRegistry?: ToolRegistry,
  cliWhitelist: string[] = [],
  proxyConfigs?: McpProxyToolConfig[],
  resolver?: PodResolver,
  agent?: string | null,
  userAgent?: string,
  /** Hands out minted credentials. Required: every driver resolves credentials through it. */
  credentials?: CredentialBroker,
  /** Enforces the caller's `policy.<tool>.args` before every tool call. */
  argsGuard?: ArgsGuard,
  /** Records call latency and errors. Optional: absent in tests that don't care. */
  metrics?: MetricsPort,
  /** Runs before a Code Mode script executes (LLM-as-judge); absent when the judge is off. */
  codeModeGate?: (code: string) => Promise<ArgsGuardOutcome>,
  /** In-process reviewer of the preflight trace; replaces the `_REVIEW_URL` sidecar when set. */
  traceReview?: TraceReview,
  /**
   * Serves `skill://` resources and the Skills extension. Optional: without a
   * registry no skills handlers or capabilities are registered, so a
   * deployment that does not use skills behaves exactly as before.
   */
  skills?: SkillRegistry,
  /** Counts SKILL.md reads; absent when usage stats are off. */
  skillUsage?: { record(event: SkillReadEvent): void },
  /** MCP Guard admission for remote mcp_proxy upstreams; absent means unguarded. */
  guard?: AdmissionService,
  callGuard?: CallGuard,
  sensitiveNamespaces: readonly string[] = [],
  replayProjections?: ReplayProjectionRepository,
  /** Records non-passthrough tool calls (mcp_proxy, http, cli) for WebUI metrics & audit. */
  onToolCall?: ToolCallObserver,
  /** ADR 0019: ranked instructions block, resolved per `initialize` request; undefined keeps today's list. */
  rankedSkillInstructions?: string,
  /** ADR 0019: tool pointers. Absent, or toggle off, means tool descriptions are unchanged. */
  skillHints?: SkillHintsPort,
  /** ADR 0024: what happens to changes after text from outside. Absent: nothing. */
  changeLock?: ChangeLock,
): Server {
  if (!credentials) throw new Error('buildMcpServer requires a credential broker');
  const broker: CredentialBroker = credentials;
  // Pull-based skills are invisible to a model that never looks, so the
  // initialize result names the ones this profile can read (names only).
  const skillGlobs = profileService.getSkillsForProfile?.(profile) ?? [];
  const instructions = composeInstructions([
    skills ? (rankedSkillInstructions ?? skillsInstructions(skills, skillGlobs)) : undefined,
    limitsInstructions({
      resultFiles: profileHasResultFiles(proxyConfigs, profileService.getToolsForProfile(profile)),
    }),
  ]);
  const server = new Server(
    { name: 'splicedock', version: PACKAGE_VERSION },
    {
      ...(instructions === undefined ? {} : { instructions }),
      capabilities: skills
        ? {
            tools: {},
            resources: {},
            // SEP-2640 (Final) declares the extension under `extensions`; hosts
            // like Claude Code read it only there. `experimental` is kept for
            // clients built against the earlier draft.
            extensions: { [SKILLS_EXTENSION_ID]: SKILLS_CAPABILITY },
            experimental: { [SKILLS_EXTENSION_ID]: SKILLS_CAPABILITY },
          }
        : { tools: {} },
    },
  );

  if (skills) {
    // ADR 0012: an absent profile `skills` key serves no skills. The config
    // loader already normalizes it to an empty list; `?? []` covers callers
    // that build profiles in memory.
    registerSkillHandlers(
      server,
      skills,
      skillGlobs,
      skillUsage && { record: (read) => skillUsage.record({ ...read, profile }) },
    );
  }

  const builtinAccess = {
    isToolAllowed: (name: string): boolean => profileService.isToolAllowedForProfile(profile, name),
    // An absent registry registers no skill built-ins, so this only gates them
    // per profile (ADR 0012): skills configured means the fallback tools appear.
    hasSkills: (profileService.getSkillsForProfile?.(profile) ?? []).length > 0,
    // ADR 0015: no tool uses these yet; absent accessors mean off.
    skillImport: profileService.isSkillImportEnabled?.(profile) === true,
    skillLearn: profileService.isSkillLearnEnabled?.(profile) === true,
  };
  /** `corp` stands for the namespaces that begin with `corp__` as well. */
  const isSensitive = (namespace: string): boolean =>
    sensitiveNamespaces.some((name) => namespace === name || namespace.startsWith(`${name}__`));
  // The gateway answers calls to its own names itself, and clients refuse a list with a name in it twice.
  const callableTools = (): McpToolDef[] => profileService.getToolsForProfile(profile)
    .filter((tool) => !builtinTool(tool.name) && tool.name !== codeModeDef.name);
  server.setRequestHandler('tools/list', async () => {
    const visible = await admittedTools(callableTools(), toolRegistry, callGuard);
    // ADR 0019: pointers go on copies of registry tools only, and only when the
    // profile has the skills fallback tools and the toggle is on.
    const pointers = skills && skillHints && builtinAccess.hasSkills
      ? await skillHints.pointers(skillGlobs, visible.map((tool) => tool.name)).catch((error: unknown) => {
        logger.warn('skill hints: tool pointers failed, listing tools unchanged', {
          profile,
          error: error instanceof Error ? error.message : String(error),
        });
        return undefined;
      })
      : undefined;
    const listed = pointers && pointers.size > 0
      ? visible.map((tool) => { const line = pointers.get(tool.name); return line === undefined ? tool : withPointer(tool, line); })
      : visible;
    return {
      tools: [
        ...(profileService.isCodeModeEnabled(profile) ? [codeModeDef] : []),
        ...listedBuiltinTools('head', builtinAccess),
        ...listed,
        ...listedBuiltinTools('tail', builtinAccess),
      ],
    } as ListToolsResult;
  });

  const guardCaller = (): GuardCaller => {
    const caller = currentCaller();
    return { profile, agent: agent ?? null, authenticated: caller?.authenticated === true, tokenId: caller?.tokenId ?? null };
  };

  async function callBuiltin(builtin: BuiltinTool, args: Record<string, unknown>, signal: AbortSignal | undefined, script: ScriptRun | undefined): Promise<ToolResult> {
    const { name } = builtin.def;
    const after = builtin.changes ? await changeLock?.check({ caller: guardCaller(), tool: name, origin: name, changes: true }, { script }) : null;
    if (!after) return await builtin.call(args, { signal }) as ToolResult;
    if (!argsGuard) return failure('Denied: no person can be asked about this call');
    const gate = await argsGuard({ tool: name, configName: name, args, after });
    if (gate.kind === 'blocked') return failure(gate.message);
    if (!gate.approved) after.noted();
    await gate.settle.dispatched();
    try {
      const result = await builtin.call(args, { signal }) as ToolResult;
      await gate.settle.result(!result.isError);
      return result;
    } catch (error) {
      await gate.settle.result(false);
      throw error;
    }
  }

  const dispatch = async (toolName: string, callArgs: Record<string, unknown>, signal?: AbortSignal, preflight?: PreflightCall, script?: ScriptRun): Promise<ToolResult> => {
    const { exchange, operation } = preflight ?? {};
    const simulated = preflight?.phase === 'preview';
    const requestId = randomUUID().slice(0, 12);
    const safeName = sanitizeForLog(toolName);

    const builtin = builtinTool(toolName);
    // Built-ins are never registry-backed, so Code Mode preflight refuses them too.
    if (preflight && (builtin ||
        !['http', 'mcp_proxy', 'cli', 'cli_passthrough'].includes(toolRegistry?.getTool(toolName)?.driver ?? ''))) {
      return { content: [{ type: 'text', text: 'Code Mode preflight does not support this tool' }], isError: true };
    }

    const permitted = builtin ? builtin.availableFor(builtinAccess) : builtinAccess.isToolAllowed(toolName);
    if (!permitted) {
      return {
        content: [{ type: 'text', text: `Tool '${safeName}' not found for profile '${profile}'` }],
        isError: true,
      } as ToolResult;
    }

    if (builtin) return await callBuiltin(builtin, callArgs, signal, script);

    // In production, toolRegistry is always provided; missing it is a misconfiguration.
    if (!toolRegistry) {
      logger.error('tool registry missing', { request_id: requestId, tool: safeName, profile });
      throw new Error('Tool registry is not available');
    }

    const found = toolRegistry.getTool(toolName);
    if (!found) {
      return { content: [{ type: 'text', text: `Tool '${safeName}' not registered` }], isError: true } as ToolResult;
    }

    const entry = found;
    // Policy, approval card and driver get the same arguments, with native types (arrays, objects, numbers, booleans).
    const rawArgs = entry.driver === 'http' || entry.driver === 'cli'
      ? withoutNulls((entry.config as HttpToolConfig | CliToolConfig).params ?? [], callArgs)
      : callArgs;
    // Only the HTTP and CLI drivers need text. Structured values (for `format: json` params) are
    // serialised, not String()-ed to "[object Object]".
    const stringArgs = Object.fromEntries(
      Object.entries(rawArgs).map(([k, v]) => [k, typeof v === 'string' ? v : typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)])
    );
    // Bounded labels only: the registered tool name and its config namespace, never arguments.
    const upstream = originOf(entry);
    const subject = `mcp_proxy:${upstream}`;
    const caller = guardCaller();
    const call: GuardedCall | undefined = changeLock && { caller, tool: toolName, origin: upstream, ...effectOf(entry, toolName, rawArgs, stringArgs) };
    /** What the driver or MCP Guard would answer without sending or starting anything. */
    const refusal = async (): Promise<CallRefusal | undefined> => {
      if (await callGuard?.sendsPlaceholder(rawArgs)) return { rule: 'mcp_guard.outbound-placeholder', text: PLACEHOLDER_DENIAL_TEXT, harmless: true };
      if (entry.driver === 'mcp_proxy') {
        const verdict = await callGuard?.previewCall({ caller, subjectKey: subject, args: rawArgs });
        return verdict && !verdict.allowed ? { ...guardDenial(verdict, subject), harmless: true } : undefined;
      }
      if (toolName.endsWith('__run') && entry.driver === 'cli_passthrough') return commandRefusal(entry.config as CliPassthroughToolConfig, rawArgs);
      const text = entry.driver === 'http' ? httpProblem(entry.config as HttpToolConfig, stringArgs)
        : entry.driver === 'cli' ? cliProblem(entry.config as CliToolConfig, stringArgs) : undefined;
      return text === undefined ? undefined : { rule: INVALID_ARGUMENTS, text };
    };
    let settle: ArgsSettle | undefined;
    let after = call && await changeLock?.check(call, { script, simulated });
    if (argsGuard) {
      // The driver of a command line has rules of its own, and asks for itself. Otherwise a person would be asked twice.
      const asksItself = entry.driver === 'cli_passthrough';
      const gate = await argsGuard({
        tool: toolName, configName: entry.config.name, args: rawArgs, refusal, ...(simulated ? { simulated: preflight.mode } : {}), ...(asksItself ? {} : { after }),
      });
      if (gate.kind === 'blocked') return { content: [{ type: 'text', text: gate.message }], isError: true } as ToolResult;
      if (gate.approved) after = null;
      if (simulated) preflight.hold(gate.settle);
      else settle = gate.settle;
    } else if (after?.holds) return failure('Denied: no person can be asked about this call');
    // An approval is spent when the call leaves the gateway. Until then a failure gives it back, and nothing is counted.
    let sending: Promise<void> | undefined;
    const unseen = entry.driver === 'cli_passthrough' ? undefined : after; // that driver knows who has looked at a call
    const onSend: OnSend = () => {
      if (!sending) unseen?.noted();
      return (sending ??= settle?.dispatched() ?? Promise.resolve());
    };
    /** Never throws: a call that ran must not look failed because its approval could not be updated. */
    const settleCall = async (success: boolean): Promise<void> => {
      if (!settle) return;
      try {
        if (!sending) return await settle.preSendFailure();
        await sending;
        await settle.result(success);
      } catch (err) {
        logger.error('approval settle failed', { tool: safeName, error: err instanceof Error ? err.message : String(err) });
      }
    };

    const start = Date.now();
    let errorKind: 'tool_error' | 'exception' | undefined;
    /** Set when the gateway refused the call, or withheld its result. */
    let deniedRule: string | undefined;
    // Generation the call was admitted under; release must still be on it.
    let callGeneration: number | undefined;
    const span = trace.getTracer('splicedock').startSpan('tool.call', {
      attributes: {
        'splicedock.tool': safeName, 'splicedock.profile': profile, 'splicedock.driver': entry.driver, 'splicedock.request_id': requestId,
        ...(simulated ? { 'splicedock.simulated': true } : {}),
      },
    });
    /** What the tool has said, an error of its own included, is about to reach the agent. */
    const mayArrive = async (): Promise<boolean> => {
      if (!call || !sending || simulated || deniedRule !== undefined || await changeLock?.received(call) !== false) return true;
      deniedRule = 'mcp_guard.outside_text_unmarked';
      return false;
    };
    try {
      const result = await route();
      await settleCall(!result.isError);
      if (result.isError) errorKind = 'tool_error';
      return await mayArrive() ? result : failure(UNMARKED_TEXT);
    } catch (err) {
      errorKind = 'exception';
      span.recordException(err instanceof Error ? err : String(err));
      await settleCall(false);
      if (err instanceof UnansweredCallError) return { content: [{ type: 'text', text: err.message }], isError: true };
      if (!(await mayArrive())) return failure(UNMARKED_TEXT);
      throw err;
    } finally {
      const durationMs = Date.now() - start;
      if (!simulated) metrics?.toolCallDuration.observe({ upstream, tool: safeName }, durationMs / 1000);
      if (errorKind) {
        if (!simulated) metrics?.toolCallErrors.inc({ upstream, tool: safeName, kind: errorKind });
        span.setStatus({ code: SpanStatusCode.ERROR });
      }
      // A simulated call reached nothing. Only a refusal is worth a record: it ends the run.
      // The passthrough driver records its own calls, but it never sees one that was refused before it.
      if (onToolCall && (entry.driver !== 'cli_passthrough' || deniedRule !== undefined) && (!simulated || deniedRule !== undefined)) {
        const configName = entry.config.name;
        const argc = Object.keys(rawArgs).length;
        if (deniedRule !== undefined) {
          onToolCall({
            tool: configName,
            decision: 'deny',
            rule: deniedRule,
            argv_len: argc,
            duration_ms: durationMs,
            request_id: requestId,
          });
        } else {
          const subtool =
            entry.driver === 'mcp_proxy' && toolName.startsWith(`${configName}__`)
              ? toolName.slice(configName.length + 2)
              : undefined;
          onToolCall({
            tool: configName,
            decision: 'allow',
            ...(subtool ? { rule: subtool } : {}),
            argv_len: argc,
            duration_ms: durationMs,
            request_id: requestId,
          });
        }
      }
      span.end();
      logger.info(simulated ? 'tool call simulated' : 'tool call', {
        request_id: requestId,
        tool: safeName,
        profile,
        agent: agent ?? profile,
        ...clientLogFields(server.getClientVersion(), userAgent),
        driver: entry.driver,
        duration_ms: durationMs,
        ...(errorKind ? { error: errorKind } : {}),
      });
    }

    async function spillFor(cfg: McpProxyToolConfig | undefined, r: ToolResult): Promise<ToolResult> {
      // Revocation can land while the call is in flight: discard the late result.
      const late = await withheld();
      if (late) return late;
      // Inspect BEFORE spilling: a blocked result must never reach disk or the caller.
      const verdict = await callGuard?.checkResult(r, { allowSecrets: cfg?.allow_secrets === true });
      if (verdict && !verdict.ok) {
        deniedRule = `mcp_guard.${verdict.reason}`;
        logger.warn('mcp guard blocked result', { tool: safeName, reason: verdict.reason });
        return { content: [{ type: 'text', text: `Result blocked by MCP Guard: ${verdict.reason}` }], isError: true } as ToolResult;
      }
      if (verdict && verdict.masked > 0) {
        logger.info('mcp guard masked result', { tool: safeName, masked: verdict.masked });
        r = { ...verdict.result, content: [...(verdict.result.content ?? []), { type: 'text', text: maskedNote(verdict.masked) }] };
      }
      // The check above awaits: a revoke that landed meanwhile must still stop the release.
      const lateAfterInspection = await withheld();
      if (lateAfterInspection) return lateAfterInspection;
      if (!cfg?.result_files) return r;
      const spilled = await spillResultFiles(r, cfg.result_files);
      // The spill awaits too: a revoke that landed during it must not leave artifacts or references behind.
      const lateAfterSpill = await withheld();
      if (lateAfterSpill) {
        await spilled.discard();
        return lateAfterSpill;
      }
      return spilled.release();
    }

    /**
     * The release check runs after dispatch, so the refusal must say the call may have run:
     * a caller that retries a write would otherwise apply it twice. "May", because the driver
     * can also answer locally (a reconnect that lost its admission) without sending anything.
     */
    async function withheld(): Promise<ToolResult | null> {
      const cause = (await callGuard?.releaseDenial(subject, callGeneration)) ?? null;
      if (cause === null) return null;
      deniedRule = `mcp_guard.not_admitted:${cause} ${subject}`;
      logger.warn('mcp guard discarded late result', { tool: safeName, reason: 'not-admitted', cause, subject });
      const text = `Result blocked by MCP Guard: not-admitted (${cause}): ${RELEASE_DENIAL_TEXT[cause]}. ` +
        'The call may already have reached the upstream and taken effect even though no result is returned, ' +
        'so check the upstream state before retrying. See Guard → Protections (/admin/dockwatch).';
      return { content: [{ type: 'text', text }], isError: true } as ToolResult;
    }

    async function route(): Promise<ToolResult> {
      if (callGuard) {
        // For every driver: a value that was masked in the result of an MCP server can be written with another tool.
        // First of all, because a refused call reads nothing and must not mark the session.
        if (await callGuard.sendsPlaceholder(rawArgs)) {
          deniedRule = 'mcp_guard.outbound-placeholder';
          logger.warn('mcp guard denied call', { tool: safeName, reason: 'outbound-placeholder' });
          return { content: [{ type: 'text', text: PLACEHOLDER_DENIAL_TEXT }], isError: true } as ToolResult;
        }
        // Mark BEFORE the sensitive read runs so no interleaving lets both through.
        if (entry.driver !== 'mcp_proxy' && isSensitive(upstream)) await callGuard.recordSensitiveRead(caller);
        if (entry.driver === 'mcp_proxy') {
          const verdict = await callGuard.checkCall({ caller, subjectKey: subject, args: rawArgs });
          if (!verdict.allowed) {
            const denial = guardDenial(verdict, subject);
            deniedRule = denial.rule;
            logger.warn('mcp guard denied call', {
              tool: safeName,
              reason: verdict.reason,
              subject,
              rule_ids: verdict.ruleIds,
              ...(verdict.cause ? { cause: verdict.cause } : {}),
              ...(verdict.staleSources ? { stale_sources: verdict.staleSources } : {}),
            });
            return failure(denial.text);
          }
          callGeneration = verdict.generation;
        }
      }
      if (entry.driver === 'mcp_proxy') {
        const namespace = upstream;
        // A minted credential is per caller: a driver carries one credential
        // set, so mixing callers would send one's calls under another's
        // identity. Key the cache by profile/agent for minted auth; every
        // other backend keeps the bare name.
        const backendConfig = proxyConfigs?.find(c => c.name === namespace);
        const driverKey = proxyDriverKey(
          namespace,
          usesMintedCredential(backendConfig?.auth) ? { profile, agent: agent ?? null } : undefined,
        );
        let driver = proxyDrivers.get(driverKey);
        if (!driver && proxyConfigs && resolver) {
          const cfg = proxyConfigs.find(c => c.name === namespace);
          if (cfg) {
            try {
              const ips = await resolver.resolve(cfg.service_dns);
              if (ips.length > 0) {
                // Connect via the headless Service DNS (NOT a pinned pod IP): the
                // driver re-resolves to a live pod on every (re)connect, so it
                // survives an upstream pod being replaced. Pinning a pod IP left
                // this shared, long-lived driver wedged after a redeploy/drain —
                // reconnect kept dialing the dead IP → "Proxy not connected".
                const newDriver = new McpProxyDriver(
                  cfg,
                  broker,
                  undefined,
                  // Minted credentials are per profile/agent: the driver re-resolves
                  // auth on every request and needs to know whose credential to ask for.
                  {
                    profile,
                    agent: agent ?? null,
                    authenticated: currentCaller()?.authenticated === true,
                    tokenId: currentCaller()?.tokenId ?? null,
                  },
                  guard,
                );
                const connectStart = Date.now();
                try {
                  await newDriver.connect();
                } catch (connectErr) {
                  metrics?.upstreamConnectFailures.inc({ upstream: namespace });
                  throw connectErr;
                }
                metrics?.upstreamConnectDuration.observe({ upstream: namespace }, (Date.now() - connectStart) / 1000);
                proxyDrivers.set(driverKey, newDriver);
                driver = newDriver;
                logger.info('lazy upstream connect succeeded', { upstream: namespace, profile_scoped: usesMintedCredential(cfg.auth) });
              }
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              // Identity refusals are about this caller, not the upstream: surface them.
              if (err instanceof Error && message.startsWith('credential_identity_')) throw err;
              logger.warn('lazy upstream connect failed', { upstream: namespace, error: message });
            }
          }
        }
        if (!driver) throw new Error(`No proxy driver for namespace '${namespace}'`);
        const result = operation && signal
          ? await driver.callReviewedTool(toolName, rawArgs, operation, signal, onSend)
          : await driver.callTool(toolName, rawArgs, onSend) as ToolResult;
        return await spillFor(backendConfig ?? entry.config as McpProxyToolConfig, result);
      }

      if (entry.driver === 'http') {
        const httpConfig = entry.config as HttpToolConfig;
        return await callHttpTool(httpConfig, stringArgs, broker, exchange, onSend) as ToolResult;
      }

      if (entry.driver === 'cli') {
        const cliConfig = entry.config as CliToolConfig;
        // The driver refuses it. Without a rule the audit log would show the call as allowed.
        if (!cliWhitelist.includes(cliConfig.command)) deniedRule = 'cli_whitelist';
        return await callCliTool(cliConfig, stringArgs, cliWhitelist, operation, signal, onSend) as ToolResult;
      }

      if (entry.driver === 'cli_passthrough') {
        // Route by tool-name suffix: `<name>__help` or `<name>__run`.
        const kind = toolName.endsWith('__help') ? 'help' : toolName.endsWith('__run') ? 'run' : null;
        if (!kind) {
          return { content: [{ type: 'text', text: `Unknown passthrough variant for '${safeName}'` }], isError: true } as ToolResult;
        }
        if (operation && signal) return callReviewedCliPassthrough(entry.config as CliPassthroughToolConfig, kind, rawArgs, cliWhitelist, broker, operation, signal, onSend, after);
        return await callCliPassthrough(entry.config as CliPassthroughToolConfig, kind, rawArgs, cliWhitelist, broker, undefined, onSend, after) as ToolResult;
      }

      return { content: [{ type: 'text', text: 'Unknown driver type' }], isError: true } as ToolResult;
    }
  };

  server.setRequestHandler('tools/call', async (request, ctx) => toWireResult(await callTool(request, ctx)));

  async function callTool(request: { params: { name: string; arguments?: Record<string, unknown> } }, ctx: { mcpReq: { signal: AbortSignal } }): Promise<ToolResult> {
    const name = request.params.name;
    const args = request.params.arguments ?? {};
    if (name === codeModeDef.name) {
      if (!profileService.isCodeModeEnabled(profile)) return { content: [{ type: 'text', text: 'Code Mode is disabled for this profile' }], isError: true };
      const code = args.code as string;
      let settle: ArgsSettle | undefined;
      if (codeModeGate) {
        const gate = await codeModeGate(code);
        if (gate.kind === 'blocked') return { content: [{ type: 'text', text: gate.message }], isError: true };
        settle = gate.settle;
      }
      if (settle) {
        await settle.dispatched();
        try {
          const result = await runCodeMode(code, ctx.mcpReq.signal);
          await settle.result(!result.isError);
          return result;
        } catch (err) {
          await settle.result(false);
          throw err;
        }
      }
      return runCodeMode(code, ctx.mcpReq.signal);
    }
    return dispatch(name, args, ctx.mcpReq.signal);
  }

  async function runCodeMode(code: string, signal: AbortSignal | undefined): Promise<ToolResult> {
    const script = await changeLock?.begin(guardCaller());
    const mode = process.env.SPLICEDOCK_CODE_MODE_PREFLIGHT?.trim();
    const preflightProfiles = process.env.SPLICEDOCK_CODE_MODE_PREFLIGHT_PROFILES?.split(',').map(name => name.trim()) ?? [];
    if (mode && mode !== 'off' && preflightProfiles.includes(profile)) {
      const mock = process.env.SPLICEDOCK_CODE_MODE_MOCK_URL;
      const review = process.env.SPLICEDOCK_CODE_MODE_REVIEW_URL;
      const caller = currentCaller();
      if (!mock || !caller?.authenticated || !['observe', 'enforce'].includes(mode) ||
          (!review && (!traceReview || await traceReview.available?.() === false))) {
        return { content: [{ type: 'text', text: 'Code Mode preflight requires an authenticated profile and configured local sidecars' }], isError: true };
      }
      const projections: Projection[] = [];
      let capturedRun = '';
      // A configured sidecar wins; otherwise the in-process judge reviews the trace.
      const services = review || !traceReview
        ? localPreflightServices(mock, review ?? '')
        : { ...localPreflightServices(mock, ''), review: traceReview };
      // The simulation reserves each approval it needs, so two equal calls need two of them.
      // They go back before the review: the real run reserves and uses them itself.
      const held: ArgsSettle[] = [];
      let simulating = true;
      const giveBack = async (): Promise<void> => {
        simulating = false;
        for (const settle of held.splice(0)) await settle.preSendFailure();
      };
      const hold = (settle: ArgsSettle): void => {
        held.push(settle);
        // A script can fail while the approval of a call it did not await is still being looked up.
        if (!simulating) void giveBack().catch(() => undefined);
      };
      const result = await executeWithPreflight({
        executeCode,
        capture: replayProjections ? ({ runId, phase, seq, entry }) => { capturedRun = runId; projections.push(projectEntry(entry, phase, seq)); } : undefined,
        code,
        profile,
        catalog: () => callableTools().filter(tool => ['http', 'mcp_proxy', 'cli', 'cli_passthrough'].includes(toolRegistry?.getTool(tool.name)?.driver ?? '')),
        dispatch: (tool, input, phase, exchange, sig, operation) =>
          dispatch(tool, input, sig, { phase, mode: mode === 'enforce' ? 'enforce' : 'observe', exchange, operation, hold }, script),
        services: {
          ...services,
          review: async (input, sig) => {
            await giveBack();
            return await services.review(input, sig);
          },
        },
        signal,
        allowLive: mode === 'enforce',
      }).finally(async () => {
        await giveBack().catch(() => undefined); // An unsettled reservation expires on its own.
      });
      if (replayProjections && projections.length) {
        // Best-effort audit trail: a storage failure never changes the run's outcome.
        await replayProjections.record(profile, capturedRun, projections, Date.now(), 24 * 3600_000).catch(() => undefined);
      }
      return result;
    }
    return executeCode(code, callableTools, (tool, input, runSignal) => dispatch(tool, input, runSignal ?? signal, undefined, script), signal);
  }

  return server;
}

export interface McpExpressAppOptions {
  /** If provided, each SSE session allocates its own per-session proxy drivers (pinned pod IPs). */
  proxyConfigs?: McpProxyToolConfig[];
  /** Required when proxyConfigs is set — resolves service DNS to pod IPs. */
  resolver?: PodResolver;
  /** Optional metrics handle — increments session/connection counters when provided. */
  metrics?: MetricsPort;
  /**
   * When provided, a `Authorization: Bearer <profile-token>` on POST /mcp binds
   * the session to the profile this returns and the ?profile= query is ignored.
   * A bearer that resolves to null → 401. Absent/other auth → legacy ?profile=.
   */
  lookupProfileByToken?: ProfileTokenLookup;
  /**
   * When true, a valid profile-token bearer is mandatory: no/invalid bearer → 401
   * and ?profile= is ignored entirely. Default true; false is the explicit
   * opt-out that allows the legacy ?profile= path.
   */
  requireProfileToken?: boolean;
  /** The credential broker shared by every connection this app serves. */
  credentials: CredentialBroker;
  /** Enforces the caller's `policy.<tool>.args` on every tool type. */
  argsGuard?: ArgsGuard;
  /** LLM-as-judge gate for Code Mode scripts; absent when the judge is off. */
  codeModeGate?: (code: string) => Promise<ArgsGuardOutcome>;
  /** In-process preflight trace reviewer; absent when the judge is off. */
  traceReview?: TraceReview;
  /** Skills catalog; absent means no Skills extension. */
  skills?: SkillRegistry;
  /** MCP Guard admission shared by every lazily connected upstream; absent means unguarded. */
  guard?: AdmissionService;
  /** MCP Guard call-time enforcement; absent means no enforcement. */
  callGuard?: CallGuard;
  /** What happens to changes after text from outside (ADR 0024); absent means nothing. */
  changeLock?: ChangeLock;
  /** Upstream namespaces whose use taints the caller as having read sensitive data. */
  sensitiveNamespaces?: readonly string[];
  replayProjections?: ReplayProjectionRepository;
  /** Counts SKILL.md reads; absent when usage stats are off. */
  skillUsage?: { record(event: SkillReadEvent): void };
  /** Records non-passthrough tool calls (mcp_proxy, http, cli) for WebUI metrics & audit. */
  onToolCall?: ToolCallObserver;
  /** ADR 0019 skill discovery hints; absent means none. */
  skillHints?: SkillHintsPort;
  /** Largest JSON-RPC body POST /mcp accepts, in bytes (`server.max_request_bytes`). */
  maxBodyBytes?: number;
}

/** Default POST /mcp body limit: room for large tool arguments, still bounded against abuse. */
export const DEFAULT_MCP_MAX_BODY_BYTES = 8 * 1024 * 1024;

/**
 * `Deprecation` header value (RFC 9745) for the ?profile= path: the date from
 * which the unauthenticated query selection counts as deprecated. It is a past
 * date on purpose. The path is off by default (`require_profile_token: true`)
 * and only reachable through the explicit `require_profile_token: false`
 * opt-out; there is no `Sunset` date because the opt-out stays.
 */
const QUERY_SELECTION_DEPRECATED_AT = '@' + Date.UTC(2026, 10, 18) / 1000;

export function createMcpExpressApp(
  profileService: ProfileAccess,
  toolRegistry: ToolRegistry,
  proxyDrivers: DriverMap,
  cliWhitelist: string[],
  options: McpExpressAppOptions,
): express.Application {
  const { proxyConfigs, resolver, lookupProfileByToken, requireProfileToken = true, credentials, maxBodyBytes = DEFAULT_MCP_MAX_BODY_BYTES } = options;
  const warnQueryFallback = createQueryFallbackWarner(profile =>
    logger.warn('profile selected via ?profile= query (server.require_profile_token is false); use a profile token', { profile }),
  );
  const app = express();
  app.disable('x-powered-by');

  // One handler serves both protocol eras from the same server definition:
  // 2026-07-28 (per-request envelope, `server/discover`) and the 2025-era
  // stateless leg. Every request gets a fresh Server built for its caller, so
  // nothing is retained between requests and the gateway stays stateless.
  const factory = (ctx: McpRequestContext): Server => {
    const binding = ctx.authInfo?.extra?.[BINDING_KEY] as RequestBinding | undefined;
    if (!binding) throw new Error('mcp request reached the server factory without a caller binding');
    return buildMcpServer(
      binding.profile,
      profileService,
      proxyDrivers,
      toolRegistry,
      cliWhitelist,
      proxyConfigs,
      resolver,
      binding.agent,
      binding.userAgent,
      credentials,
      options.argsGuard,
      options.metrics,
      options.codeModeGate,
      options.traceReview,
      options.skills,
      options.skillUsage,
      options.guard,
      options.callGuard,
      options.sensitiveNamespaces,
      options.replayProjections,
      options.onToolCall,
      binding.rankedSkillInstructions,
      options.skillHints,
      options.changeLock,
    );
  };
  const mcpHandler = createMcpHandler(factory, {
    legacy: 'stateless',
    onerror: (error) => logger.warn('mcp handler error', { error_type: errorType(error) }),
  });
  const serveMcp = toNodeHandler(mcpHandler);

  // Stateless Streamable HTTP endpoint — one server per request, no session to lose.
  // `sessionIdGenerator: undefined` disables session validation entirely, so this
  // route can never emit `session_not_found`; nothing is retained between requests,
  // so it survives pod restarts and scales across replicas. The legacy stateful
  // `/sse` + `/messages` transport was removed (2026-06-17) — its in-memory session
  // Map dropped sessions on any stream cut, and the client never re-initialised.
  // The JSON-RPC body limit comes from `server.max_request_bytes` (default 8 MiB)
  // rather than Express's 100 KiB default, still bounding request buffering against abuse.
  app.post('/mcp', express.json({ limit: maxBodyBytes }), async (req: Request, res: Response) => {
    // Bearer profile binding: a valid profile token binds the session to its
    // profile and the ?profile= query is ignored. An unknown bearer is 401 and
    // never falls back to the query — that fallback would be a self-escalation
    // hole (any caller could pick a more-privileged profile via ?profile=).
    let boundProfile: string | null = null;
    let tokenId: string = LEGACY_QUERY_TOKEN_ID;
    let agent: string | null = null;
    if (lookupProfileByToken) {
      const binding = await resolveBoundProfile(req.headers['authorization'], lookupProfileByToken);
      if (binding.unauthorized) {
        options.metrics?.profileSelection.inc({ source: 'none' });
        res.status(401).json({ error: 'invalid_profile_token' });
        return;
      }
      boundProfile = binding.profile;
      if (binding.tokenId) tokenId = binding.tokenId;
      agent = binding.agent ?? null;
    }
    if (requireProfileToken && !boundProfile) {
      options.metrics?.profileSelection.inc({ source: 'none' });
      res.status(401).json({ error: 'profile_token_required' });
      return;
    }
    const queryProfile = requireProfileToken ? undefined : req.query['profile'];
    const source: ProfileSelectionSource = boundProfile ? 'bearer' : queryProfile !== undefined ? 'query' : 'none';
    options.metrics?.profileSelection.inc({ source: source === 'query' ? 'legacy_query' : source });
    const rawProfile = boundProfile ?? String(queryProfile ?? 'default');
    const profile = /^[a-zA-Z0-9_-]{1,64}$/.test(rawProfile) ? rawProfile : 'default';
    if (source === 'query') {
      warnQueryFallback(profile);
      res.setHeader('Deprecation', QUERY_SELECTION_DEPRECATED_AT);
      res.append('Link', '<https://docs.splicedock.dev/connect.html#selection>; rel="deprecation"');
    }

    if (Array.isArray(req.body)) {
      res.status(400).json({ error: 'batch_not_supported' });
      return;
    }

    const rankedSkillInstructions = await rankedInstructionsFor(options, profileService, toolRegistry, profile, req.body);
    const binding: RequestBinding = {
      profile,
      tokenId,
      agent,
      userAgent: req.headers['user-agent'],
      authenticated: boundProfile !== null && tokenId !== LEGACY_QUERY_TOKEN_ID,
      rankedSkillInstructions,
    };
    // The SDK passes `req.auth` through to the server factory as `authInfo`;
    // it never reads the bearer itself. The binding was resolved above.
    (req as Request & { auth?: AuthInfo }).auth = {
      token: '',
      clientId: tokenId,
      scopes: [],
      extra: { [BINDING_KEY]: binding },
    };
    await runWithCaller(
      { profile, tokenId, authenticated: binding.authenticated, agent },
      () => serveMcp(req, res, req.body),
    );
  });

  // The gateway is stateless: it offers no SSE stream on GET and no session to
  // end on DELETE. The MCP Streamable HTTP transport expects 405 for both.
  app.all('/mcp', (_req: Request, res: Response) => {
    res
      .status(405)
      .set('Allow', 'POST')
      .json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
  });

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'not_found' });
  });

  // Final error handler: without it Express answers with an HTML page that, when
  // NODE_ENV is unset, includes the stack trace. Never echo the exception.
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const status = errorStatus(err);
    logger.warn('mcp request failed', { status, error_type: errorType(err), ...bodySizeFields(err) });
    res.status(status).json({ jsonrpc: '2.0', error: jsonRpcError(status), id: null });
  });

  return app;
}

/** A driver result on the wire: MCP requires `content`, drivers may leave it out. */
function toWireResult(result: ToolResult): CallToolResult {
  return { ...result, content: result.content ?? [] } as CallToolResult;
}

/** `AuthInfo.extra` key carrying the caller binding from the route to the server factory. */
const BINDING_KEY = 'splicedock.binding';

/** Who is calling, resolved by the POST /mcp route before the SDK sees the request. */
interface RequestBinding {
  profile: string;
  tokenId: string;
  agent: string | null;
  userAgent: string | undefined;
  authenticated: boolean;
  rankedSkillInstructions: string | undefined;
}

/** HTTP status carried by an Express/body-parser error, or 500. */
function errorStatus(err: unknown): number {
  const e = (typeof err === 'object' && err !== null ? err : {}) as { status?: unknown; statusCode?: unknown };
  for (const candidate of [e.status, e.statusCode]) {
    if (typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 400 && candidate <= 599) return candidate;
  }
  return 500;
}

/** body-parser's declared length and limit on a 413, so oversize requests can be sized. */
function bodySizeFields(err: unknown): { declared_bytes?: number; limit_bytes?: number } {
  const e = (typeof err === 'object' && err !== null ? err : {}) as { type?: unknown; length?: unknown; limit?: unknown };
  if (e.type !== 'entity.too.large') return {};
  const fields: { declared_bytes?: number; limit_bytes?: number } = {};
  if (typeof e.length === 'number' && Number.isFinite(e.length)) fields.declared_bytes = e.length;
  if (typeof e.limit === 'number' && Number.isFinite(e.limit)) fields.limit_bytes = e.limit;
  return fields;
}

/** The error's `type` (body-parser) or class name — safe to log, unlike its message. */
function errorType(err: unknown): string {
  const e = (typeof err === 'object' && err !== null ? err : {}) as { type?: unknown; name?: unknown };
  if (typeof e.type === 'string') return sanitizeForLog(e.type);
  return typeof e.name === 'string' ? sanitizeForLog(e.name) : 'unknown';
}

function jsonRpcError(status: number): { code: number; message: string } {
  if (status === 400) return { code: -32700, message: 'Parse error' };
  if (status === 413) return { code: -32600, message: 'Request body too large' };
  if (status < 500) return { code: -32600, message: 'Invalid request' };
  return { code: -32603, message: 'Internal error' };
}
