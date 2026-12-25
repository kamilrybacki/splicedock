import type { McpToolDef } from '../../contracts/internal/mcp/tool.js';
import type { ToolResult } from '../../contracts/outbound/tool-result.js';

export const codeModeDef: McpToolDef = {
  name: 'code_mode__execute',
  description: 'Execute an async JavaScript workflow. Use tools.list(), tools.search(query), and await tools.call(name, args). A refused call or a tool error does not throw; it returns {isError:true}, so check it. A call throws if its backend cannot be reached or the script has used up its calls. Return only the data needed. Every call uses your profile and normal approvals. No filesystem, network, or timers. Limits: 50 calls, 4 concurrent, 30 seconds, 64 KiB result. Calls that have started can still finish after an error or timeout, so check the state before you run a script again.',
  inputSchema: { type: 'object', properties: { code: { type: 'string', maxLength: 65536 } }, required: ['code'], additionalProperties: false },
};

/** `signal` is scoped to one run: it aborts on a timeout, a cancellation and
 *  when the run ends. A call that has not started yet is then not sent; one that
 *  has started runs to its end, because the drivers do not take the signal. */
export type CodeDispatch = (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<ToolResult>;

export interface CodeExecutor {
  (
    code: string,
    catalog: () => McpToolDef[],
    dispatch: CodeDispatch,
    signal?: AbortSignal,
  ): Promise<ToolResult>;
}
