// Type aliases (not interfaces) so they are assignable to open-shaped ToolResult.

/** A result the gateway builds itself (CLI, HTTP, error replies): text blocks only. */
export type McpCallResult = {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
};

/**
 * A result relayed from an upstream MCP server. Upstreams may return any MCP
 * content block (image, audio, resource, resource_link), not only text.
 */
export type UpstreamCallResult = {
  content: Array<{ type: string; [key: string]: unknown }>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
};
