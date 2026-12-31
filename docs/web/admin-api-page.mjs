/** Sections of the "Admin API" page. tests/unit/docs-coverage.test.ts compares its routes with the code. */
const c = text => `<code>${text.replace(/</g, '&lt;')}</code>`;
const link = (href, text) => `<a href="${href}">${text}</a>`;

const TOKENS = [
  ['GET /api/v1/profile-tokens', `All tokens, also the revoked ones, with ${c('profile')}, ${c('agent')}, ${c('created_at')}, ${c('last_used_at')}, ${c('expires_at')} and ${c('revoked_at')}. Never the token itself.`],
  ['POST /api/v1/profile-tokens', `Create a token from ${c('profile')}, ${c('expires_in_seconds')} and an optional ${c('agent')}, a label of your choice. The answer is the only one that contains ${c('token')}.`],
  ['PATCH /api/v1/profile-tokens/:id', `Change the label: ${c('{"agent":"codex"}')}, or ${c('null')} for none. The token keeps working.`],
  ['POST /api/v1/profile-tokens/:id/rotate', 'Replace the token. The old one stops working at once, and the answer has the new one.'],
  ['POST /api/v1/profile-tokens/:id/revoke', `Revoke it, with ${c('{"reason":"manual"}')} or ${c('"compromised"')}.`],
  ['DELETE /api/v1/profile-tokens/:id', `The same as revoking with ${c('manual')}.`],
];

const PROFILES = [
  ['GET /api/v1/profiles', `All profiles with their globs, policy and revision. ${c('?format=yaml')} gives them as YAML.`],
  ['GET /api/v1/profiles/:name', `One profile. ${c('resolved_tools')} lists the tools that its globs match now.`],
  ['GET /api/v1/profiles/:name/manifest', `Its YAML text in ${c('manifest')}, and its ${c('revision')}.`],
  ['PUT /api/v1/profiles/:name/manifest', `Save a new text: ${c('manifest')}, and in ${c('base_revision')} the revision you read. If somebody saved in between, you get ${c('409 revision_conflict')} with their version in ${c('current')}.`],
  ['POST /api/v1/profiles/manifest', `Create a profile from ${c('manifest')}. The text needs a ${c('name')}.`],
  ['POST /api/v1/profiles/validate', `Check ${c('manifest')} without saving it.`],
  ['POST /api/v1/profiles', `Create or change a profile with JSON: ${c('name')}, ${c('tools')}, ${c('skills')}, ${c('enable_code_mode')} and ${c('policy')}. A field you leave out keeps its value. This does not check the revision, and it removes the comments of a manifest.`],
  ['DELETE /api/v1/profiles/:name', 'Delete a profile. Its tokens stay valid but find no tools.'],
];

const TOOLS = [
  ['GET /api/v1/tools', `The tools with their configuration, 20 per page. ${c('page')} and ${c('per_page')} (up to 100) move through them, and ${c('source')} selects those from the YAML (${c('file')}) or those added later (${c('runtime')}). ${c('?format=yaml')} gives all of them as YAML.`],
  ['GET /api/v1/tools/:id', `One tool. The id is its full name, such as ${c('crm__get_user')}.`],
  ['POST /api/v1/tools', `Add an ${c('http')} or ${c('cli')} tool. The body is the same object as an entry under ${c('tools')} in the YAML. An added tool with the same id is replaced.`],
  ['PUT /api/v1/tools/:id', 'Change an added tool. Its name cannot change.'],
  ['DELETE /api/v1/tools/:id', 'Delete an added tool.'],
];

const SERVERS = [
  ['GET /api/v1/mcp-upstreams', `The MCP servers, those from the YAML included.`],
  ['POST /api/v1/mcp-upstreams', `Add a server: ${c('name')}, ${c('service_dns')}, ${c('port')} and the other fields of an ${c('mcp_proxy')} tool. The host must match ${c('server.mcp_upstream_allowlist')}.`],
  ['PUT /api/v1/mcp-upstreams/:name', 'Change an added server. Its name cannot change.'],
  ['DELETE /api/v1/mcp-upstreams/:name', 'Delete an added server.'],
];

const PROPOSALS = [
  ['GET /api/v1/tool-proposals', `The drafts of agents. ${c('status')} can be ${c('pending')}, ${c('approved')} or ${c('rejected')}.`],
  ['GET /api/v1/tool-proposals/:id', 'One draft.'],
  ['POST /api/v1/tool-proposals/:id/approve', `Add the tool as drafted. A draft that needs a credential answers ${c('400 credentials_required')}: finish it in the admin UI.`],
  ['POST /api/v1/tool-proposals/:id/complete', 'Mark a draft as approved after you added the tool yourself. This does not add a tool.'],
  ['POST /api/v1/tool-proposals/:id/reject', `Reject it, with an optional ${c('note')}.`],
];

const POLICIES = [
  ['GET /api/v1/policies', `The policy of every tool: the one from the YAML, the stored overrides, and in ${c('effective')} the one that applies.`],
  ['GET /api/v1/policies/:name', 'The same for one tool.'],
  ['PUT /api/v1/policies/:name', `Store an override: ${c('{"policy":{"cli":{…}}}')}.`],
  ['DELETE /api/v1/policies/:name', `Remove the override. ${c('cleared')} says whether there was one.`],
  ['POST /api/v1/policies/:name/dry-run', `Ask what would happen to the arguments in ${c('argv')}. The answer has the ${c('decision')} and the ${c('rule')} behind it. Send a ${c('policy')} as well to test one that is not stored. For ${c('cli_passthrough')} tools only.`],
];

const APPROVALS = [
  ['GET /api/v1/approvals', `Requests, newest first. ${c('limit')} is 200 and at most 500. ${c('status')} can be ${c('pending')}, ${c('approved')}, ${c('reserved')}, ${c('consumed')}, ${c('rejected')}, ${c('expired')} or ${c('failed')}.`],
  ['GET /api/v1/approvals/:id', 'One request.'],
  ['POST /api/v1/approvals/:id/approve', `Approve it. A request that needs a security key answers ${c('409 webauthn_required')}.`],
  ['POST /api/v1/approvals/:id/reject', 'Reject it.'],
  ['POST /api/v1/approvals/:id/consent-link', `Get the address where a person approves with a security key. An older link of the same request stops working.`],
  ['POST /api/v1/profile-tokens/:id/consent-credential', `Get a credential with which a script can approve one request of this token. Off unless ${c('server.consent.weak.enabled')} is ${c('true')}.`],
  ['POST /api/v1/consent/weak/:id/approve', `Approve a request with that ${c('credential')}. This route takes the profile token that made the request, not the administrator token. A request that needs a security key is refused.`],
];

const GRANTS = [
  ['GET /api/v1/grants', 'The learned grants, the exceptions, and whether learning is on.'],
  ['POST /api/v1/grants/:id/revoke', `Revoke a grant. The id ${c('all')} revokes every one.`],
  ['POST /api/v1/grant-exceptions', `Never learn a verb: ${c('tool')}, and ${c('verb_path')} (all verbs if you leave it out). ${c('"remove": true')} deletes the exception.`],
];

const KEYS = [
  ['GET /api/v1/webauthn/credentials', `The enrolled keys. A key whose ${c('trusted')} is ${c('false')} no longer approves.`],
  ['DELETE /api/v1/webauthn/credentials/:id', 'Revoke a key.'],
  ['GET /api/v1/webauthn/enroll', 'The page that enrolls a key. Open it in a browser that is signed in to the admin UI.'],
  ['POST /api/v1/webauthn/register/options', 'Used by that page.'],
  ['POST /api/v1/webauthn/register/verify', 'Used by that page.'],
];

const GUARD = [
  ['GET /api/v1/mcp-reviews', 'MCP servers that wait for a decision, with their findings and with what is different from the version that was approved last.'],
  ['POST /api/v1/mcp-reviews/decide', `Decide on one: ${c('subject_key')}, ${c('subject_digest')} and ${c('findings_digest')} from the list, and a ${c('decision')} of ${c('approved')} or ${c('rejected')}. The answer ${c('202')} names a request in ${c('approval_id')}. The decision counts when somebody approves that request.`],
  ['GET /api/v1/outside-text', `Which tools of each MCP server change something, whether it returns ${link('guard.html#outside-text', 'text that others have written')}, and which calls came after such a text. ${c('mode')} says what happens to them: ${c('counting')}, ${c('holding')}, or ${c('off')} while the guard is off. ${c('days')} is 30 and at most 90.`],
  ['POST /api/v1/outside-text', `Say it for one server: ${c('subject_key')} and ${c('subject_digest')} from the list, ${c('changing')} with the names of all its tools that change something, and ${c('outside_text')} with ${c('true')}, ${c('false')} or ${c('null')} (nobody has said). Leave out what should stay. It counts at once.`],
  ['GET /api/v1/dockwatch', 'The age and the number of entries of each threat list that the guard needs.'],
];

const BREAKER = [
  ['GET /api/v1/breaker', `The state of each scope: ${c('global')}, or ${c('profile:<name>')} and ${c('token:<hash>')} if ${c('server.breaker.scopes')} asks for them. A scope appears after its first call.`],
  ['POST /api/v1/breaker/:scope/:action', `The action ${c('trip')} opens the breaker of a scope, ${c('reset')} closes it.`],
];

const OBSERVE = [
  ['GET /api/v1/health', 'Whether the gateway answers. Needs no token.'],
  ['GET /api/v1/status', 'The number of tools of each type, and the MCP servers that were called since the start.'],
  ['GET /api/v1/audit', `Decisions, newest first. ${c('limit')} is 200 and at most 2000. ${c('tool')} and ${c('decision')} (${c('allow')}, ${c('deny')} or ${c('approval')}) filter them.`],
  ['GET /api/v1/audit/stream', 'New decisions as server-sent events, without the earlier ones.'],
  ['GET /api/v1/usage', `Calls and denials per tool. ${c('since')}, such as ${c('60m')} or ${c('24h')}, counts recent calls in ${c('calls_in_window')}, for at most 24 hours.`],
  ['GET /api/v1/usage/:name', 'One tool, with its calls per minute and per hour.'],
  ['GET /api/v1/manifest', 'The configuration in use as one YAML file: the server settings, the tools and the profiles.'],
];

const PUSH = [
  ['GET /api/v1/push/vapid-public-key', 'The key that a browser needs to subscribe.'],
  ['POST /api/v1/push/subscribe', 'Send notifications of new requests to this browser.'],
  ['POST /api/v1/push/unsubscribe', 'Stop them.'],
];

export function adminApiSections({ terminal, table, paragraph, repository }) {
  const routes = rows => table(['Route', 'What it does'], rows.map(([route, text]) => [`<code class="route">${route}</code>`, text]));
  return [
    ['sign-in', 'Sign in', paragraph(`Send the administrator token as a bearer token. The API is on the admin port: ${c('http://127.0.0.1:8789')} on the machine of the gateway, or ${link('self-hosting.html#https', 'the HTTPS address of your proxy')} from anywhere else.`) +
      terminal('Example', `curl -fsS http://127.0.0.1:8789/api/v1/status \\
  -H "Authorization: Bearer $SPLICEDOCK_ADMIN_TOKEN"
# {"data":{"tool_count":3,"by_driver":{"mcp_proxy":0,"http":1,"cli":0,"cli_passthrough":2},"upstreams":[]}}`) +
      paragraph(`To give each person or script a token of its own, list them in ${c('server.admin_tokens')}. All of them can do the same, and approvals carry the name:`) +
      terminal('Gateway configuration', `server:
  admin_token_env: SPLICEDOCK_ADMIN_TOKEN
  admin_tokens:
    - name: alice
      token_env: SPLICEDOCK_ADMIN_TOKEN_ALICE
    - name: ci
      token_file: /run/secrets/splicedock-ci`) +
      paragraph(`The session cookie of the admin UI works too. A request with the cookie that changes something also needs the header ${c('x-splicedock-csrf')} with any value.`) +
      paragraph('Threat sources, skills, the Guard switches and the API keys saved in the admin UI have no routes here. Change them in the admin UI.')],
    ['answers', 'Answers and errors', paragraph(`The API takes and returns JSON. Most answers have the form ${c('{"data": …}')}. ${c('201')} means created and names the new address in ${c('Location')}, and ${c('204')} means done, without a body. Times are in milliseconds since 1970.`) +
      paragraph(`An error has a code for your script and a message for you: ${c('{"error":{"code":"not_found","message":"Tool \'crm__x\' not found"}}')}.`) +
      table(['Status', 'Meaning'], [
        [c('400'), 'A field is missing or has a wrong value.'],
        [c('401'), 'The token is missing or wrong.'],
        [c('403'), `Not allowed, for example without the header ${c('x-splicedock-csrf')} or when a feature is off.`],
        [c('404'), 'There is no such entry or no such route. The routes of a feature that is off, such as MCP Guard, do not exist.'],
        [c('409'), 'It conflicts with the current state, for example a name that is taken, a tool from the YAML, or a request that was decided before.'],
        [c('422'), `The configuration is not valid. ${c('details')} names each mistake.`],
        [c('429'), `Too many requests. ${c('Retry-After')} says how many seconds to wait.`],
        [c('500'), 'The gateway could not finish. Its log has the reason.'],
      ]) +
      paragraph('One IP address can send 120 requests per minute. Behind a reverse proxy the gateway sees only the address of the proxy, so everybody shares this limit.')],
    ['tokens', 'Profile tokens', routes(TOKENS) + paragraph(`${link('connect.html#create-token', 'Create a profile token')} shows a full request, and ${link('policy-mechanisms.html#token-policy', 'token policy')} the settings for how long tokens live.`)],
    ['profiles', 'Profiles', routes(PROFILES)],
    ['tools', 'Tools and MCP servers', routes(TOOLS) +
      paragraph(`Only tools that were added while the gateway runs can be changed here. An entry of the YAML answers ${c('409')}. The command of a ${c('cli')} tool must be in ${c('server.cli_whitelist')}, and a ${c('cli_passthrough')} tool can only come from the YAML.`) +
      routes(SERVERS) +
      paragraph(`${link('tools.html#agent-drafting', 'Tools that an agent drafted')} wait for a decision:`) +
      routes(PROPOSALS)],
    ['policies', 'Policies', routes(POLICIES) + paragraph(`The name is that of the tool in the YAML, such as ${c('gh')}. All of these routes take ${c('?profile=')} for the override of one profile. ${link('access-policy.html', 'Access policy')} explains which policy wins.`)],
    ['approvals', 'Approvals, grants and security keys', routes(APPROVALS) + paragraph(`An approval or rejection is recorded with the name of the administrator token that you send. ${link(repository + '/blob/main/docs/hardening/webauthn-runbook.md#one-time-credentials-for-scripts', 'One-time credentials for scripts')} explains the last two routes.`) + routes(GRANTS) + routes(KEYS)],
    ['guard', 'Guard and circuit breaker', routes(GUARD) + routes(BREAKER) + paragraph(`${link('policy-mechanisms.html#breaker', 'Circuit breaker')} explains what an open breaker changes.`)],
    ['observe', 'Status, audit log and usage', routes(OBSERVE) + paragraph(`Prometheus reads ${c('/metrics')}, see ${link('webui.html#metrics', 'Prometheus metrics')}.`)],
    ['push', 'Web Push', paragraph(`The approvals page uses these routes. They answer ${c('404 push_disabled')} without ${link('webui.html#phone', 'VAPID keys')}.`) + routes(PUSH)],
  ];
}
