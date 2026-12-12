// Server `instructions` that say what this gateway cannot do yet.
//
// An agent that hits a missing capability tends to improvise (for example reading
// a `file://` path through `readMcpResource`) and fails with a confusing client
// error. The `initialize` result reaches most clients' system prompt for free, so
// the known gaps are stated there, once, and only for profiles they affect.
// Keep every line short: this text is paid for in every session.

/** The slice of an `mcp_proxy` tool config this module reads. */
export interface ResultFilesBackend {
  name: string;
  result_files?: unknown;
}

/** A tool the profile can call; only the name matters here. */
export interface ProfileToolName {
  name: string;
}

/** What differs between profiles and decides which limits are worth mentioning. */
export interface LimitsContext {
  /** The profile can call a tool whose results are written to files by `result_files`. */
  resultFiles: boolean;
}

/**
 * True when the profile holds at least one tool of a backend that spills binary
 * results to files. Tool names are `<backend>__<tool>`, so the separator keeps
 * `compool` from matching a backend called `compoolx`.
 */
export function profileHasResultFiles(
  configs: readonly ResultFilesBackend[] | undefined,
  tools: readonly ProfileToolName[],
): boolean {
  if (!configs) return false;
  return configs.some(
    cfg => cfg.result_files !== undefined && tools.some(tool => tool.name.startsWith(`${cfg.name}__`)),
  );
}

const RESULT_FILES_NOTE =
  'Not available yet: some tool results are saved as files inside the Splicedock server and come back as JSON with kind "splicedock.result_file" and a path. ' +
  'That path is not readable through MCP resources (Splicedock serves only skill:// resources, so readMcpResource on a file:// path fails) and there is no tool to read it. ' +
  'Read the path directly only if that directory is mounted where you run; otherwise use size_bytes and sha256 from the reference, shell access to the server, or ask the operator.';

/** The "not available yet" line for one profile, or undefined when nothing applies. */
export function limitsInstructions(context: LimitsContext): string | undefined {
  return context.resultFiles ? RESULT_FILES_NOTE : undefined;
}

/** Joins the parts that exist into one `instructions` string, or undefined if none do. */
export function composeInstructions(parts: readonly (string | undefined)[]): string | undefined {
  const present = parts.filter((part): part is string => part !== undefined && part !== '');
  return present.length === 0 ? undefined : present.join('\n\n');
}
