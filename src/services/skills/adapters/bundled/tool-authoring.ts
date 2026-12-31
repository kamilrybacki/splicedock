// Bundled read-only skill for safe agent-assisted runtime tool authoring.
// Served under `skill://splicedock/tool-authoring/SKILL.md`.

export const TOOL_AUTHORING_SKILL_NAME = 'tool-authoring';
export const TOOL_AUTHORING_SKILL_PATH = `splicedock/${TOOL_AUTHORING_SKILL_NAME}`;
export const TOOL_AUTHORING_SKILL_URI = `skill://${TOOL_AUTHORING_SKILL_PATH}/SKILL.md`;

const SKILL_MD = `---
name: tool-authoring
description: Design, validate, and safely propose new SpliceDock runtime tools (http, mcp_proxy, cli) as human-reviewed drafts using SpliceDock's built-in tool_authoring__* MCP tools.
---

# SpliceDock Tool Authoring Guide

Use this skill whenever an operator asks you to prepare or register a new SpliceDock tool:
- **HTTP endpoint (\`http\`)** — one REST/HTTPS API operation with typed parameters.
- **MCP server (\`mcp_proxy\`)** — proxy every tool of an allowlisted upstream MCP server.
- **Fixed CLI command (\`cli\`)** — one fixed executable from \`server.cli_whitelist\` with an explicit argument template.

> \`cli_passthrough\` tools cannot be proposed at runtime — they must be declared in \`splicedock.yaml\`.

## Built-in MCP Tools (\`tool_authoring__*\`)

When your profile explicitly grants \`tool_authoring__*\`, follow this exact workflow:

1. **Inspect current state** — call \`tool_authoring__list_tools\` to see existing tool IDs (avoid conflicts), existing MCP upstreams, \`server.cli_whitelist\`, \`server.mcp_upstream_allowlist\`, and pending proposals.
2. **Design & validate statically** — call \`tool_authoring__validate_tool\` with your \`config\`, optional \`auth_requirement\`, and \`rationale\`.
   - Fix every schema, SSRF, secret-hygiene, or prompt-injection error before proposing.
   - Check \`matchingProfiles\` so the operator knows which profiles would automatically see the tool once approved.
3. **Submit draft for human review** — call \`tool_authoring__propose_tool\`.
   - Proposals are saved strictly as **inactive \`pending\` drafts**. They are **never** auto-activated and never alter profiles or overwrite existing tools.
   - Give the operator the returned \`reviewUrl\` (\`/admin/tools\`) or \`wizardUrl\` (\`/admin/tools/new?proposal=<id>\`).

## Hard Security Rules (Non-Negotiable)

- **Never put secrets or \`env:\` / \`vault:\` references in \`config\`**:
  - Set \`config.auth\` to \`{ "type": "none" }\` (or omit it; \`"none"\` for \`cli\`).
  - If the endpoint needs credentials, pass \`auth_requirement: { "type": "bearer" | "basic" | "header", "headerName"?: "...", "hint": "Human description of the credential" }\`.
  - The human operator will open the draft in the Add Tool wizard and supply the actual \`env:\` or \`vault:\` reference themselves.
- **No SSRF / internal hosts on \`http\`**:
  - Only \`https://\` URLs with public hostnames are accepted; never put \`{param}\` placeholders inside the hostname or scheme.
- **Strict allowlists**:
  - \`mcp_proxy\` hostnames must match \`server.mcp_upstream_allowlist\`.
  - \`cli\` commands must appear in \`server.cli_whitelist\` (shells are always forbidden; never request secret-like env vars in \`config.env\`).
- **Clean descriptions**:
  - Write concise, factual descriptions with no hidden directives or prompt-injection phrasing.

## Reference Guides

- Read \`http.md\` for \`http\` tool schemas, path/query/body parameters, and \`auth_requirement\` examples.
- Read \`mcp-proxy.md\` for \`mcp_proxy\` upstream proposals and Dockwatch admission notes.
- Read \`cli.md\` for \`cli\` fixed-command proposals and argument templates.
`;

const HTTP_MD = `# Authoring \`http\` Tools

Use \`type: "http"\` to expose one HTTPS API operation as \`<namespace>__<name>\`.

## Example Proposal Input

\`\`\`json
{
  "config": {
    "type": "http",
    "namespace": "github_public",
    "name": "repo_info",
    "description": "Fetch public repository metadata from the GitHub REST API.",
    "method": "GET",
    "url": "https://api.github.com/repos/{owner}/{repo}",
    "params": [
      { "name": "owner", "in": "path", "required": true },
      { "name": "repo", "in": "path", "required": true }
    ],
    "auth": { "type": "none" }
  },
  "auth_requirement": {
    "type": "bearer",
    "hint": "Optional GitHub PAT with public_repo read scope for higher rate limits"
  },
  "rationale": "Read-only repository lookup for release notes automation."
}
\`\`\`

## Rules
- \`namespace\` and \`name\`: lowercase \`/^[a-z0-9][a-z0-9_-]{0,63}$/\`.
- \`method\`: \`GET\`, \`POST\`, \`PUT\`, \`PATCH\`, or \`DELETE\` (prefer \`GET\` unless mutation is required).
- \`url\`: \`https://\` only; \`{param}\` templates allowed in path/query only (never in the hostname).
- \`params\`: each entry has \`name\`, \`in\` (\`path\` | \`query\` | \`header\` | \`body\`), \`required\`, optional \`default\`, optional \`format\` (\`string\` | \`json\`).
- \`auth\`: always \`{ "type": "none" }\` in agent proposals. Describe required auth via \`auth_requirement\`.
- \`outside_text\` and \`read_only\` cannot be set by agent proposals.
`;

const MCP_PROXY_MD = `# Authoring \`mcp_proxy\` Upstreams

Use \`type: "mcp_proxy"\` to register an upstream MCP server whose tools appear as \`<name>__<tool>\`.

## Example Proposal Input

\`\`\`json
{
  "config": {
    "type": "mcp_proxy",
    "name": "context7",
    "description": "Documentation lookup MCP server.",
    "service_dns": "context7.mcp.svc.cluster.local",
    "port": 8000,
    "transport": "streamable_http",
    "auth": { "type": "none" }
  },
  "rationale": "Expose allowlisted internal Context7 MCP server."
}
\`\`\`

## Rules
- \`service_dns\` MUST match \`server.mcp_upstream_allowlist\` (check \`tool_authoring__list_tools\`).
- \`transport\`: \`"streamable_http"\` (\`/mcp\`) or \`"sse"\` (\`/sse\`).
- \`result_files\`, \`allow_secrets\` and \`outside_text\` cannot be set by agent proposals.
- With MCP Guard on, a remote upstream exposes its tools only after a second approval, the \`mcp_review\` request in Guard → Approvals.
`;

const CLI_MD = `# Authoring \`cli\` Fixed-Command Tools

Use \`type: "cli"\` to expose one fixed, whitelisted executable with an explicit argument list (\`execFile\`, \`shell: false\`).

## Example Proposal Input

\`\`\`json
{
  "config": {
    "type": "cli",
    "namespace": "net",
    "name": "dns_lookup",
    "description": "Resolve A/AAAA DNS records for a hostname using dig.",
    "command": "dig",
    "args": ["+short", "{host}"],
    "params": [
      { "name": "host", "in": "query", "required": true }
    ],
    "timeout_ms": 10000,
    "env": [],
    "auth": "none"
  },
  "rationale": "Diagnostics helper for verifying homelab DNS records."
}
\`\`\`

## Rules
- \`command\` MUST be a bare executable name present in \`server.cli_whitelist\`.
- Shell interpreters (\`sh\`, \`bash\`, \`zsh\`, etc.) are always refused.
- Do NOT put secret-like variable names (\`*_TOKEN\`, \`*_SECRET\`, \`*_KEY\`, etc.) in \`env\` — the operator adds sensitive env vars manually in Admin UI if needed.
- \`outside_text\` and \`read_only\` cannot be set by agent proposals.
`;

export const TOOL_AUTHORING_SKILL_SPEC = {
  path: TOOL_AUTHORING_SKILL_NAME,
  name: TOOL_AUTHORING_SKILL_NAME,
  description:
    'Design, validate, and safely propose new SpliceDock runtime tools (http, mcp_proxy, cli) as human-reviewed drafts using tool_authoring__* MCP tools.',
  files: {
    'SKILL.md': SKILL_MD,
    'http.md': HTTP_MD,
    'mcp-proxy.md': MCP_PROXY_MD,
    'cli.md': CLI_MD,
  },
} as const;
