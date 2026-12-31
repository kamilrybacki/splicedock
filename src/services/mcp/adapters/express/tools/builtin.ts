// Built-in MCP tools: tools Splicedock serves itself rather than through a
// YAML-defined driver (approval waiting). The MCP server
// lists and dispatches them through this registry instead of testing for
// specific names, so adding one means registering a BuiltinTool, nothing else.
//
// Code Mode is not a built-in tool in this sense: it orchestrates other tools
// and is wired into the server directly.

import type { CompatibilityCallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { ApprovalWaitLimitError } from '../../../../approvals/base.js';
import { currentCaller, type CallerIdentity } from '../../../../../common/request/context.js';

export interface BuiltinToolCallContext {
  readonly signal?: AbortSignal;
}

/** What a built-in tool may consult to decide whether one profile sees it. */
export interface BuiltinProfileAccess {
  /** Whether the profile's `tools:` allow this tool name. */
  readonly isToolAllowed: (name: string) => boolean;
  /** Whether the profile serves at least one skill (non-empty `skills:`). */
  readonly hasSkills: boolean;
  /** Whether the profile may import skills (flag set and a root configured). */
  readonly skillImport: boolean;
  /** Whether the profile may learn skills (flag set and a root configured). */
  readonly skillLearn: boolean;
}

export interface BuiltinTool {
  readonly def: Tool;
  /** 'head' tools are listed before the profile's tools, 'tail' ones after. */
  readonly listPosition: 'head' | 'tail';
  /** It changes something without a person, so it waits after text from outside (ADR 0024). None of them returns such text. */
  readonly changes?: true;
  /** Whether the profile may see and call this tool. */
  availableFor(access: BuiltinProfileAccess): boolean;
  call(args: Record<string, unknown>, ctx: BuiltinToolCallContext): Promise<CompatibilityCallToolResult>;
}

const registry = new Map<string, BuiltinTool>();

export function registerBuiltinTool(tool: BuiltinTool): void {
  registry.set(tool.def.name, tool);
}

export function unregisterBuiltinTool(name: string): void {
  registry.delete(name);
}

export function builtinTool(name: string): BuiltinTool | undefined {
  return registry.get(name);
}

/** Registered built-ins at one list position, filtered by profile access. */
export function listedBuiltinTools(
  position: BuiltinTool['listPosition'],
  access: BuiltinProfileAccess,
): Tool[] {
  return [...registry.values()]
    .filter(t => t.listPosition === position && t.availableFor(access))
    .map(t => t.def);
}

const errorText = (text: string): CompatibilityCallToolResult => ({ content: [{ type: 'text', text }], isError: true });

// ── approvals__wait ─────────────────────────────────────────────────────────

export const APPROVAL_WAIT_TOOL = 'approvals__wait';

export type ApprovalWaitHandler = (
  id: string,
  timeout: number,
  caller: CallerIdentity | undefined,
  signal?: AbortSignal,
) => Promise<string>;

/** Every profile may wait on its own approvals, so the tool is always available. */
export function approvalWaitTool(handler: ApprovalWaitHandler): BuiltinTool {
  return {
    def: {
      name: APPROVAL_WAIT_TOOL,
      description: 'Wait for your approval decision, then retry the same operation before expires_at.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' }, timeout_s: { type: 'number', minimum: 0, maximum: 120 } },
        required: ['id', 'timeout_s'],
        additionalProperties: false,
      },
    },
    listPosition: 'head',
    availableFor: () => true,
    async call(args, { signal }) {
      const { id, timeout_s: timeout } = args;
      if (typeof id !== 'string' || typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout < 0) {
        return errorText('invalid input');
      }
      try {
        const status = await handler(id, timeout, currentCaller(), signal);
        return { content: [{ type: 'text', text: JSON.stringify({ status }) }] };
      } catch (error) {
        return errorText(error instanceof ApprovalWaitLimitError ? error.message : 'approval not found');
      }
    },
  };
}
