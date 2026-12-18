// A prompt the reader pastes into a coding agent (Claude Code, Codex, ...) so the
// agent installs the Quickstart gateway and connects itself to it.
// README.md carries the same text under "Let your agent install it": keep both in step.
export const agentInstallPrompt = `Install Splicedock, a local MCP gateway, on this machine and connect yourself to it.

Rules: never print, echo or log the admin token or a profile token. Keep them in
files with mode 600 or in your client's secret store. Do not install system
packages without asking me first.

1. Check that Git, Node.js 22 or later and npm are installed, and that ports
   8788 and 8789 are free. If something is missing, stop and tell me what.
2. Clone https://github.com/kamilrybacki/splicedock.git into ./splicedock.
   In that directory run: npm ci && npm run build
3. Copy docs/web/examples/quickstart.yaml to splicedock.local.yaml and create
   the .data directory.
4. Generate a random 32-byte hex admin token and save it to
   .data/admin-token with mode 600.
5. Start the gateway in the background with node dist/main.js and these
   variables: SPLICEDOCK_CONFIG=$PWD/splicedock.local.yaml,
   SPLICEDOCK_DB_PATH=$PWD/.data/splicedock.db, and SPLICEDOCK_ADMIN_TOKEN read
   from .data/admin-token. Send its output to .data/gateway.log. Wait until
   GET http://127.0.0.1:8789/api/v1/health returns 200.
6. With the same SPLICEDOCK_ADMIN_TOKEN, run node docs/web/examples/first-call.mjs.
   It must print demo__version with the same version as node --version.
7. Create a profile token for yourself: POST
   http://127.0.0.1:8789/api/v1/profile-tokens with the admin token as a Bearer
   header and the body {"profile":"demo","agent":"<your name>","expires_in_seconds":86400}.
   HTTP 201 returns data.token and data.id.
8. Add an MCP server named splicedock to your own client configuration:
   transport Streamable HTTP, URL http://127.0.0.1:8788/mcp, header
   Authorization: Bearer <data.token>. If your client must restart to load it,
   tell me.
9. Report the gateway PID, the log path, the command that stops the gateway,
   the admin UI address (http://127.0.0.1:8789) and the token id (data.id).
   Tell me the admin token is in .data/admin-token; do not show it.`;
