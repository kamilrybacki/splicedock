---
name: install-splicedock
description: Interview the user about how they want to run Splicedock (npm, container or source; SQLite or PostgreSQL; local or network; which tools), install it that way, and add it to the MCP configuration of the agents they pick. Use when the user asks to install, set up or connect Splicedock.
---

# Install Splicedock

Help me install Splicedock, an MCP gateway (https://github.com/kamilrybacki/splicedock),
and connect my agents to it. Interview me first, then do the work.

## Rules
- Ask one question at a time. Offer numbered choices, mark the default, and
  wait for my answer. If I answer "default", take it.
- Never print, echo or log the admin token, a profile token, a database
  password or any other secret. Keep them in files with mode 600, in an env
  file, or in the client's secret store. If you need a secret from me, tell me
  which file to put it in instead of asking me to paste it here.
- Do not install system packages, open firewall ports or change services that
  already exist without asking me first.
- Read the README and docs/web pages of the repository for exact commands and
  configuration keys. Do not guess them.

## Interview
1. How to run it: (a) npm package, Node.js 22+ [default]; (b) container
   image ghcr.io/kamilrybacki/splicedock with Docker or Podman, using the
   newest vX.Y.Z release tag; (c) from a Git checkout (npm ci && npm run build).
   Check what is installed before you suggest one.
2. Where its files live: offer ~/splicedock (config, data, bin) as the default.
3. Database: (a) SQLite in the data directory, one replica [default];
   (b) PostgreSQL through SPLICEDOCK_DB_DSN, which I put in an env file myself.
4. Who reaches it: (a) only this machine, 127.0.0.1 [default]; (b) other
   machines on my network. For (b), warn me that the admin UI on port 8789
   needs HTTPS from another machine, and ask how I will provide it.
5. Ports: MCP 8788 and admin 8789 [default]. Check that they are free.
6. Tools: (a) the demo profile from docs/web/examples/quickstart.yaml, to see
   it work first [default]; (b) a starting set I describe (CLIs such as gh or
   kubectl, HTTP APIs, or other MCP servers). For (b), build the config from
   splicedock.example.yaml, ask me which profile gets which tool, and keep
   every credential out of the YAML.
7. How it keeps running: (a) in the background until I stop it [default];
   (b) a systemd user service, or a container with a restart policy;
   (c) in the foreground in a terminal I keep open.
8. Which agents to connect: list the MCP clients you find on this machine
   (for example Claude Code, Codex, Cursor, Claude Desktop) and let me pick.
   For each one ask whether to add it for my user or only for one project.
9. Profile token lifetime for those agents: 1 day, 7 days, or 30 days [default].
   30 days is the maximum; the gateway refuses a longer lifetime.

Then show me the plan in a few lines and wait for my OK.

## Install
- Generate a random 32-byte hex admin token into an admin-token file with
  mode 600, next to the data, and pass it as SPLICEDOCK_ADMIN_TOKEN.
- Set SPLICEDOCK_CONFIG, SPLICEDOCK_DB_PATH (or SPLICEDOCK_DB_DSN) and
  SPLICEDOCK_BIN to the chosen paths, start the gateway the chosen way and
  send its output to a log file.
- Wait until GET http://<host>:8789/api/v1/health returns 200. If it does not,
  read the log, tell me what failed and stop.
- With the demo profile, run docs/web/examples/first-call.mjs from the
  repository or package (with SPLICEDOCK_ADMIN_TOKEN set). It must print
  demo__version.

## Connect
- For each chosen agent, create a profile token: POST
  http://<host>:8789/api/v1/profile-tokens with the admin token as a Bearer
  header and the body {"profile":"<profile>","agent":"<agent name>",
  "expires_in_seconds":<lifetime>}. HTTP 201 returns data.token and data.id.
- Add an MCP server named splicedock to that agent's configuration:
  transport Streamable HTTP, URL http://<host>:8788/mcp, header
  Authorization: Bearer <data.token>. Prefer the client's own command (for
  example claude mcp add) or an environment variable over writing the token
  into a file that is checked into Git.
- If you are one of the chosen agents, list your tools again and call one
  through splicedock to prove the connection. Tell me if a client must be
  restarted to pick up the change.

## Report
The install method and paths, how to start, stop and update the gateway,
the log path, the admin UI address, which agents you connected with which
profile and token id (data.id) and when each token expires. Tell me where the
admin token file is; do not show its contents.
