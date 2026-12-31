import { z } from 'zod';
import { argsPolicySchema } from '../services/policy/args/schema.js';
import { sourceDefinitionSchema } from '../services/dockwatch-sources/definition.js';
import { STARTER_PACK_IDS } from '../services/dockwatch-sources/starter-pack.js';

// A key that no longer exists. Tool and top-level schemas are not strict, so
// without this a stale key would be stripped silently and the policy it held
// would stop applying without any error.
function removedKey(key: string, replacement: string, verb: 'moved' | 'removed' = 'moved', version = '3.0') {
  const where = verb === 'moved'
    ? `profiles.<profile>.${replacement} or policy_defaults.${replacement.replace(/^policy\./, '')}`
    : replacement;
  const message = replacement.startsWith('policy.')
    ? `'${key}' moved in ${version}: access policy lives on the profile side, set ${where}`
    : `'${key}' ${verb} in ${version}: use ${replacement}`;
  return z.never({ error: message }).optional();
}

const authFromSchema = z
  .string()
  .regex(/^(env:|vault:).+/, "Auth 'from' must start with 'env:' or 'vault:'");

const providerNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, 'provider name must be 1-64 chars of [A-Za-z0-9_-]');

// Where one credential value comes from: a static reference (`from`, resolved
// per call) or a minted one (`mint`, a declared credential_providers instance
// asked for a fresh value for this profile/backend). Minting is generic — the
// provider decides how, and the broker owns caching, persistence and revocation.
const credentialSourceSchema = z.union([
  z.object({ from: authFromSchema }).strict(),
  z.object({ mint: providerNameSchema }).strict(),
]);

// Auth for HTTP-shaped upstreams (http tools AND mcp_proxy backends). Defined here,
// above mcpProxyToolSchema, so the proxy schema can attach it. `from` is an env:/vault:
// reference resolved at startup by the auth resolver.
const httpAuthSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }),
  z.object({
    type: z.literal('bearer'),
    token: credentialSourceSchema,
  }),
  z.object({
    type: z.literal('basic'),
    username: z.object({ from: authFromSchema }),
    password: z.object({ from: authFromSchema }),
  }),
  z.object({
    type: z.literal('header'),
    name: z.string().min(1),
    value: credentialSourceSchema,
  }),
]);

const paramSchema = z.object({
  name: z.string().min(1),
  in: z.enum(['path', 'query', 'body', 'header']).default('query'),
  required: z.boolean().default(false),
  default: z.string().optional(),
  // What the agent is told to send. Default is a plain string. In a body, 'number' and
  // 'boolean' are sent as such, and 'json' as the parsed value (objects/arrays), for
  // APIs that take structured bodies.
  format: z.enum(['string', 'number', 'boolean', 'json']).optional(),
});

const retrySchema = z.object({
  max_attempts: z.number().int().min(1).max(10).default(3),
  backoff_ms: z.number().int().min(100).default(500),
});

// For what happens after text from outside (ADR 0024). A result of a tool with `outside_text` can have text that others
// have written, such as mails, web pages or issues. A tool with `read_only` changes nothing. Without these, an MCP
// server is asked about in its review, an http tool changes something unless its method is GET, and a command does
// unless Splicedock knows that it only reads.
const outsideTextSchema = z.boolean().optional();
const readOnlySchema = z.boolean().optional();

const mcpProxyToolSchema = z.object({
  type: z.literal('mcp_proxy'),
  name: z.string().min(1),
  service_dns: z.string().min(1),
  port: z.number().int().min(1).max(65535).default(8000),
  // 'streamable_http': POST /mcp via StreamableHTTPClientTransport (mcp-bridge pods).
  // 'sse': GET /sse via SSEClientTransport (supergateway-style pods).
  transport: z.enum(['streamable_http', 'sse']).default('streamable_http'),
  description: z.string().min(1).optional(),
  refresh_interval_ms: z.number().int().min(60_000).default(600_000),
  retry: retrySchema.optional(),
  // Binary results (embedded resource blobs, image, audio) are written to files
  // under `dir` and replaced by a JSON reference (path, size, sha256), so large
  // artifacts do not enter model context. `dir` must be visible to the agent.
  result_files: z.object({
    dir: z.string().min(1).refine(d => d.startsWith('/'), 'dir must be an absolute path'),
    max_bytes: z.number().int().min(1).max(1_073_741_824).default(26_214_400),
    max_total_bytes: z.number().int().min(1).max(1_073_741_824).default(104_857_600),
  }).optional(),
  // Results of this server reach the agent with the secrets in them: MCP Guard neither
  // masks nor blocks them. Only for a server whose job is to hand secrets out, such as
  // Vault. Arguments are checked as before.
  allow_secrets: z.boolean().optional(),
  // Counts more than the answer in the review.
  outside_text: outsideTextSchema,
  // Auth to send to the upstream. Most backends are unauthenticated MCP proxies
  // (netpol-protected), but some require a credential the proxy must attach itself —
  // e.g. a service reached directly instead of via a Bearer-injecting sidecar.
  auth: httpAuthSchema.prefault({ type: 'none' }),
  args_policy: removedKey('args_policy', 'policy.<tool>.args'),
  policy: removedKey('policy', 'policy.<tool>'),
});

const httpToolSchema = z.object({
  type: z.literal('http'),
  name: z.string().min(1),
  namespace: z.string().min(1),
  description: z.string().min(1),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  url: z.string().min(1),
  params: z.array(paramSchema).default([]),
  auth: httpAuthSchema.prefault({ type: 'none' }),
  outside_text: outsideTextSchema,
  read_only: readOnlySchema,
  retry: retrySchema.optional(),
  // Client-side request timeout. Omitted -> 30s (right for most HTTP tools);
  // some tools front a long-running backend — e.g. teammates__consult runs a
  // real LLM agent turn — so it is configurable. The ceiling sits above the
  // teammates consult server's own ~930s timeout so its structured error
  // arrives before the client aborts. Optional (not defaulted) so hand-built
  // configs and existing tools need not set it. Do NOT pair a long timeout with
  // `retry`: the backend starts real work on receipt, so a retry double-runs it.
  timeout_ms: z.number().int().min(1000).max(1_200_000).optional(),
  args_policy: removedKey('args_policy', 'policy.<tool>.args'),
  policy: removedKey('policy', 'policy.<tool>'),
});

const cliToolSchema = z.object({
  type: z.literal('cli'),
  name: z.string().min(1),
  namespace: z.string().min(1),
  description: z.string().min(1),
  command: z.string().min(1).regex(/^[a-zA-Z0-9_-]+$/, 'command must be a bare executable name'),
  // args are passed directly to execFile (shell: false) — never interpolated into a shell string
  args: z.array(z.string()).default([]),
  params: z.array(paramSchema).default([]),
  timeout_ms: z.number().int().min(1000).max(300000).default(30000),
  env: z.array(z.string()).default([]),
  outside_text: outsideTextSchema,
  read_only: readOnlySchema,
  auth: z.literal('none').default('none'),
  policy: removedKey('policy', 'policy.<tool>'),
});

// Install instructions executed by splicedock itself at startup (before the MCP server binds).
// The script runs inside the splicedock container as the splicedock user, with:
//   - SPLICEDOCK_BIN on PATH (writable output dir for the binary)
//   - npm_config_prefix=$SPLICEDOCK_BIN (so `npm install -g` targets the writable dir)
//   - user-declared env vars merged in (for URL/version interpolation)
// The script should place an executable named after the tool's `command` field somewhere on PATH
// (typically `$SPLICEDOCK_BIN/<name>` for curl|tar, or `npm install -g <pkg>` for npm packages).
const cliPassthroughInstallSchema = z.object({
  script: z.string().min(1),
  // Extra env vars (for URLs, versions, etc.). Secrets should live in container env via values.yaml
  // extraEnv, not here — these values are visible in the rendered helm manifest.
  env: z.record(z.string(), z.string()).prefault({}),
  // If true, splicedock startup aborts on install failure. Default false: the tool is logged and
  // skipped so the rest of splicedock still serves.
  required: z.boolean().default(false),
  // Installer timeout.
  timeout_ms: z.number().int().min(1000).max(600000).default(120000),
});

// Env var reference — either a bare name (read from splicedock's process env) or an auth
// reference that splicedock resolves at startup from env:/vault: sources.
//
// Examples:
//   GH_TOKEN                                          # bare name, read from process.env
//   { name: GH_TOKEN, from: env:MY_OTHER_VAR }         # rename from another env var
//   { name: GH_TOKEN, from: vault:secret/data/example/github#runner_pat }
const envNameSchema = z.string().min(1).regex(/^[A-Z_][A-Z0-9_]*$/, 'bare env name must be SHOUTY_CASE');

const cliPassthroughEnvRefSchema = z.union([
  envNameSchema,
  z.object({ name: envNameSchema, from: authFromSchema }).strict(),
  z.object({ name: envNameSchema, mint: providerNameSchema }).strict(),
]);

// Fine-grained argv policy for cli_passthrough tools (the `cli` part of an
// access policy). Every field is optional; when set, ALL constraints must pass
// (intersection). Evaluation order is deterministic and documented in
// src/services/policy/cli/rules.ts.
// `--long-name` or `-x` (single short char).
const flagNameSchema = z
  .string()
  .regex(/^(--[A-Za-z0-9][A-Za-z0-9_.-]*|-[A-Za-z0-9])$/, 'flag must be --long-name or -x');

export const cliToolPolicySchema = z.object({
  // Exact-match allow-list on argv[0]. Mutually exclusive with deny_subcommands.
  allow_subcommands: z.array(z.string().min(1)).max(200).optional(),
  // Exact-match deny on argv[0].
  deny_subcommands: z.array(z.string().min(1)).max(200).optional(),
  // Allowed multi-token paths matched as a prefix against argv. Each entry is
  // a list of consecutive non-flag argv tokens. Example: [["repo","view"]]
  // for `gh repo view ...`. Mutually exclusive with deny_subcommand_paths.
  //
  // Path extraction is tool-aware (src/services/policy/cli/flags/arity.ts): built-in
  // flag tables for gh and kubectl (by command basename), extended by the
  // tool's own `value_flags` / `boolean_flags`. `--flag=value` and `-xVALUE` never
  // consume the next token; a known value flag always does (even `--`); `--`
  // ends flags. A flag whose arity is unknown is read both ways, and the call
  // is denied with rule `ambiguous_argv` when the readings disagree on any
  // path-rule outcome (fail closed).
  allow_subcommand_paths: z.array(z.array(z.string().min(1)).min(1)).max(200).optional(),
  // Deny multi-token argv prefixes. Example: [["repo","delete"]].
  // Same path-extraction caveat as allow_subcommand_paths above.
  deny_subcommand_paths: z.array(z.array(z.string().min(1)).min(1)).max(200).optional(),
  // Substring deny on any single argv element. Cheap, regex-free.
  deny_args: z.array(z.string().min(1)).max(200).optional(),
  // Per-argv-element regex deny (anchored or not — operator's choice).
  // Regexes are compiled by `loader.ts::validateAccessPolicies` at
  // config-load time; invalid patterns fail startup. Avoid nested
  // quantifiers (`(a+)+`) — they invite catastrophic backtracking and run on
  // every hot-path call.
  deny_args_regex: z.array(z.string().min(1)).max(200).optional(),
  // Coarse regex against the whole space-joined argv. Same compile-time
  // validation and backtracking caveat as deny_args_regex.
  deny_argv_regex: z.array(z.string().min(1)).max(50).optional(),
  // Every entry must appear in argv, either as an exact token (`--foo`) or
  // as the prefix of a `flag=value` token (`--foo=bar`). Short flags must be
  // listed verbatim.
  require_args: z.array(z.string().min(1)).max(50).optional(),
  // Any-of group: at least ONE entry from each inner list must appear, using
  // the same exact-or-prefix match as require_args.
  // Useful for "must specify --namespace OR -n".
  require_any_of: z.array(z.array(z.string().min(1)).min(1)).max(20).optional(),
  // Defense against argv-explosion DoS.
  max_args: z.number().int().min(1).max(10000).default(256),
  // Paths whose matches require operator approval instead of running. They
  // must not overlap deny_subcommand_paths (deny always wins, so compilePolicy
  // rejects the overlap). The path-extraction caveat from
  // deny_subcommand_paths applies.
  approval_subcommand_paths: z.array(z.array(z.string().min(1)).min(1)).max(200).optional(),
  // Subcommands whose matches require operator approval (not overlapping deny_subcommands).
  approval_subcommands: z.array(z.string().min(1)).max(200).optional(),
  // Emit a structured log entry on every accepted invocation in addition to
  // the always-on deny log.
  audit: z.boolean().default(false),
  // Flag arity describes the CLI, not who may call it, so it lives on the tool.
  value_flags: removedKey('value_flags', 'value_flags on the cli_passthrough tool itself', 'moved'),
  boolean_flags: removedKey('boolean_flags', 'boolean_flags on the cli_passthrough tool itself', 'moved'),
  on_violation: removedKey('on_violation', 'nothing: a violation is always denied', 'removed'),
}).strict();

// Who may do what with one tool. Lives on the profile side
// (`profiles.<p>.policy.<tool>`) or in `policy_defaults.<tool>` for profiles
// without their own entry. A profile entry REPLACES the default entry as a
// whole; nothing is merged.
//   cli            argv rules, cli_passthrough tools only
//   args           declarative argument rules (deny / approval), any tool type
//   require_strong approvals for this tool need strong (WebAuthn) consent
export const toolAccessPolicySchema = z.object({
  cli: cliToolPolicySchema.optional(),
  args: argsPolicySchema.optional(),
  require_strong: z.boolean().optional(),
}).strict();

const accessPolicyMapSchema = z.record(z.string().min(1), toolAccessPolicySchema);

// cli_passthrough exposes any CLI uniformly through two tools per entry:
//   <name>__help(subcommand?)  — runs `<command> [subcommand] --help`
//   <name>__run(args: string[], cwd?: string) — runs `<command> <args>` in cwd (execFile, shell:false)
// Claude discovers the tool's capabilities by reading --help output at session time,
// then invokes __run with a typed array (no shell parsing, no injection risk).
const cliPassthroughToolSchema = z.object({
  type: z.literal('cli_passthrough'),
  name: z.string().min(1).regex(/^[a-zA-Z0-9_]+$/, 'name must be alphanumeric/underscore'),
  description: z.string().min(1),
  // Full path to the executable. Must match an entry in server.cli_whitelist.
  command: z.string().min(1),
  deny_subcommands: removedKey('deny_subcommands', 'policy.<tool>.cli.deny_subcommands'),
  policy: removedKey('policy', 'policy.<tool>.cli'),
  args_policy: removedKey('args_policy', 'policy.<tool>.args'),
  // Flag arity declarations for subcommand-path extraction, merged over the
  // built-in table for the tool's command. Long flags as `--name`, short flags
  // as `-x`. Only list flags whose arity is the same in every subcommand.
  value_flags: z.array(flagNameSchema).max(500).optional(),
  boolean_flags: z.array(flagNameSchema).max(500).optional(),
  // Without `outside_text`, what `gh` prints counts as text that others have written, and that of no other CLI does.
  outside_text: outsideTextSchema,
  read_only: readOnlySchema,
  // Env vars forwarded to install scripts and runtime tool invocations. Bare strings are read
  // from process env; object form uses splicedock's auth resolver (env: / vault:) at startup.
  env: z.array(cliPassthroughEnvRefSchema).default([]),
  timeout_ms: z.number().int().min(1000).max(300000).default(60000),
  // Built-in known-command table (gh, kubectl). 'enforce' maps aliases to
  // canonical names before policy rules run and refuses an unknown first
  // subcommand (extensions, config aliases, kubectl plugins). 'off' restores
  // the pre-table behaviour; built-in hard denies (gh api) stay either way.
  // Tools without a built-in table are unaffected.
  known_subcommands: z.enum(['enforce', 'off']).default('enforce'),
  // Run every invocation with a fresh, private HOME and XDG_* dirs (plus
  // GH_CONFIG_DIR for gh), removed after the call, so tool config, aliases
  // and extensions cannot persist between calls. Overrides declared env vars
  // of the same names. false = inherit the server's HOME (legacy).
  isolate_config: z.boolean().default(true),
  // Declarative install hint (consumed by helm, not by splicedock runtime).
  install: cliPassthroughInstallSchema.optional(),
});

export const toolSchema = z.discriminatedUnion('type', [
  mcpProxyToolSchema,
  httpToolSchema,
  cliToolSchema,
  cliPassthroughToolSchema,
]);

export const profileSchema = z.object({
  tools: z.array(z.string()).min(1),
  // Skills this profile may see, as minimatch globs matched against the skill
  // path (and its name/uri). Absent means no skills; the loader makes that an
  // explicit empty list so a future skills consumer never widens access.
  skills: z.array(z.string().min(1)).optional(),
  // Built-in workflow executor. Unlike ordinary tools, this is a profile flag:
  // neither '*' nor naming code_mode__execute in tools enables it.
  enable_code_mode: z.boolean().default(false),
  // Agent-authored skills (ADR 0015). Profile flags, default off. A true flag
  // needs the matching `skills.import.dir` / `skills.learn.dir`; the loader
  // refuses the config otherwise. The tools themselves arrive in a later slice.
  skill_import: z.boolean().default(false),
  skill_learn: z.boolean().default(false),
  // Tool name -> access policy. An entry replaces `policy_defaults.<tool>`
  // for this profile as a whole.
  policy: accessPolicyMapSchema.default({}),
}).strict();

// A named admin token: the name becomes the approver identity. Exactly one
// token source (env var or file); the token value itself never lives in config.
export const adminTokenSchema = z
  .object({
    name: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/, 'name must be 1-64 chars of [A-Za-z0-9_.-]'),
    token_env: z.string().min(1).optional(),
    token_file: z.string().min(1).optional(),
  })
  .refine(t => (t.token_env === undefined) !== (t.token_file === undefined), {
    message: 'set exactly one of token_env or token_file',
  });

// A credential_providers instance is a named minter. `command` is the generic
// adapter: any CLI that prints a credential on stdout mints for any service,
// so adding a service needs no code. The broker caches each minted value and
// persists it through credential_storage.
//
// The command runs with a minimal environment, not splicedock's own: it sees
// PATH, HOME, LANG/LC_*, TZ and TMPDIR, plus whatever `env_allowlist` names
// (copied from splicedock's process env) and `env` references (resolved at
// every mint). Nothing else is inherited.
const commandEnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'env name must be letters, digits and underscores, not starting with a digit');

export const commandProviderSchema = z
  .object({
    type: z.literal('command'),
    command: z.string().min(1),
    args: z.array(z.string()).default([]),
    // Names copied from splicedock's process env into the command's env (skipped when unset).
    env_allowlist: z.array(commandEnvNameSchema).default([]),
    // Extra variables resolved at mint time from env:/vault: references, same
    // `from` syntax as cli_passthrough env. A name may appear once across env_allowlist and env.
    env: z.array(z.object({ name: commandEnvNameSchema, from: authFromSchema }).strict()).default([]),
    timeout_ms: z.number().int().min(100).max(120_000).default(10_000),
    // Used when the command reports no expiry of its own.
    ttl_seconds: z.number().int().positive().max(2_592_000).default(3600),
    // Upper bound on how long the broker keeps any credential from this
    // provider, whatever expiry the command reports (or none). Counted from the
    // moment of minting.
    max_ttl_seconds: z.number().int().positive().max(2_592_000).default(86_400),
    output: z
      .object({
        format: z.enum(['text', 'json']).default('text'),
        // JSON only: field holding the secret, and the optional expiry fields.
        secret_field: z.string().min(1).default('token'),
        expires_in_field: z.string().min(1).optional(),
        expires_at_field: z.string().min(1).optional(),
      })
      .strict()
      .prefault({}),
  })
  .strict()
  .refine(p => p.ttl_seconds <= p.max_ttl_seconds, {
    message: 'ttl_seconds must not exceed max_ttl_seconds',
    path: ['ttl_seconds'],
  })
  .superRefine((provider, ctx) => {
    const seen = new Set<string>();
    for (const [index, name] of provider.env_allowlist.entries()) {
      if (seen.has(name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['env_allowlist', index],
          message: `env name '${name}' is declared twice (env_allowlist and env share one namespace)`,
        });
      }
      seen.add(name);
    }
    for (const [index, entry] of provider.env.entries()) {
      if (seen.has(entry.name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['env', index, 'name'],
          message: `env name '${entry.name}' is declared twice (env_allowlist and env share one namespace)`,
        });
      }
      seen.add(entry.name);
    }
  });

const credentialProviderSchema = z.discriminatedUnion('type', [commandProviderSchema]);

const credentialStorageSchema = z
  .object({
    type: z.enum(['vault', 'memory']).default('vault'),
    // Vault KV v2 *data* path prefix. One entry per (profile, backend, agent);
    // `data` is swapped for `metadata` for list/delete.
    prefix: z.string().min(1).default('secret/data/splicedock/minted'),
  })
  .strict()
  .prefault({});

/**
 * Observability: log level/format and optional OTLP trace export. Everything is
 * optional; secrets (OTLP headers) are never written here, only the NAME of the
 * env var that holds them.
 */
export const observabilitySchema = z
  .object({
    logging: z
      .object({
        level: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
        format: z.enum(['json', 'pretty']).default('json'),
      })
      .default({ level: 'info', format: 'json' }),
    otlp: z
      .object({
        enabled: z.boolean().default(false),
        // Base OTLP/HTTP URL, e.g. http://alloy.example.internal:4318. The
        // exporter appends /v1/traces. Overridden by the env var named below.
        endpoint: z.string().url().optional(),
        endpoint_env: z.string().default('OTEL_EXPORTER_OTLP_ENDPOINT'),
        // Env var holding comma-separated key=value headers (e.g. "Authorization=Bearer ...").
        headers_env: z.string().default('OTEL_EXPORTER_OTLP_HEADERS'),
        service_name: z.string().min(1).default('splicedock'),
        // Fraction of root traces to sample (parent-based).
        sample_ratio: z.number().min(0).max(1).default(1),
      })
      .default({
        enabled: false,
        endpoint_env: 'OTEL_EXPORTER_OTLP_ENDPOINT',
        headers_env: 'OTEL_EXPORTER_OTLP_HEADERS',
        service_name: 'splicedock',
        sample_ratio: 1,
      }),
  })
  .default({
    logging: { level: 'info', format: 'json' },
    otlp: {
      enabled: false,
      endpoint_env: 'OTEL_EXPORTER_OTLP_ENDPOINT',
      headers_env: 'OTEL_EXPORTER_OTLP_HEADERS',
      service_name: 'splicedock',
      sample_ratio: 1,
    },
  });

const agentRootSchema = z
  .object({ dir: z.string().min(1).optional() })
  .strict()
  .prefault({});

interface SkillsRefineInput {
  readonly dirs: readonly string[];
  readonly scan: { readonly enabled: boolean };
  readonly upload: { readonly enabled: boolean; readonly dir?: string | undefined };
  readonly import: { readonly dir?: string | undefined };
  readonly learn: { readonly dir?: string | undefined };
}

function refineUpload(skills: SkillsRefineInput, ctx: z.RefinementCtx): void {
  if (!skills.upload.enabled) return;
  // Without the scanner nothing can hold a suspicious upload for review, so it
  // would be served at once. Refuse the combination at startup.
  if (!skills.scan.enabled) {
    ctx.addIssue({
      code: 'custom',
      path: ['upload', 'enabled'],
      message: 'skills.upload.enabled requires skills.scan.enabled (uploads are scanned and held for review)',
    });
  }
  if (skills.dirs.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['upload', 'enabled'],
      message: 'skills.upload.enabled requires at least one entry in skills.dirs',
    });
    return;
  }
  const { dir } = skills.upload;
  if (dir !== undefined && !skills.dirs.includes(dir)) {
    ctx.addIssue({
      code: 'custom',
      path: ['upload', 'dir'],
      message: 'skills.upload.dir must be one of skills.dirs',
    });
  }
}

function refineAgentRoots(skills: SkillsRefineInput, ctx: z.RefinementCtx): void {
  const roots = [
    { key: 'import', dir: skills.import.dir },
    { key: 'learn', dir: skills.learn.dir },
  ] as const;
  for (const { key, dir } of roots) {
    if (dir === undefined) continue;
    if (!skills.dirs.includes(dir)) {
      ctx.addIssue({ code: 'custom', path: [key, 'dir'], message: `skills.${key}.dir must be one of skills.dirs` });
    }
    if (!skills.scan.enabled) {
      ctx.addIssue({
        code: 'custom',
        path: [key, 'dir'],
        message: `skills.${key}.dir requires skills.scan.enabled (agent-authored skills are held for review)`,
      });
    }
  }
  if (skills.import.dir !== undefined && skills.import.dir === skills.learn.dir) {
    ctx.addIssue({
      code: 'custom',
      path: ['learn', 'dir'],
      message: 'skills.import.dir and skills.learn.dir must differ',
    });
  }
}

// Discovery hints (ADR 0019). Optional: absent means the documented defaults.
// `pin` and `overrides[].skill` are globs over the skill path; `attach` and
// `detach` take tool names or globs. `detach` wins over `attach`.
export const skillHintsConfigSchema = z
  .object({
    maxToolsPerSkill: z.number().int().positive().default(12),
    maxSkillsPerTool: z.number().int().positive().default(3),
    instructionsBudget: z.number().int().min(200).default(1500),
    pin: z.array(z.string().min(1)).default([]),
    overrides: z
      .array(
        z
          .object({
            skill: z.string().min(1),
            attach: z.array(z.string().min(1)).default([]),
            detach: z.array(z.string().min(1)).default([]),
          })
          .strict(),
      )
      .default([]),
  })
  .strict();

// Skills over MCP (SEP-2640 / ADR 0012): serve SKILL.md directories as
// `skill://` resources, gated per profile. Disabled by default, so an operator
// opts in and names the roots to scan. Limits mirror the extension caps.
export const skillsConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    dirs: z.array(z.string().min(1)).default([]),
    maxFiles: z.number().int().positive().default(512),
    maxTotalBytes: z.number().int().positive().default(16_777_216),
    ttlMs: z.number().int().positive().default(300_000),
    // Cap on one skills__read / skills__bundle response, in bytes on the wire
    // (base64 and JSON escaping included; ADR 0016). Larger responses fail with an
    // explicit error that points at skills__read.
    maxResponseBytes: z.number().int().positive().default(1_048_576),
    // Opt-in to skills published by upstream MCP servers. false = off,
    // true = every upstream, an array = only the named upstreams.
    upstreams: z.union([z.boolean(), z.array(z.string().min(1))]).default(false),
    // Content scanner over every served skill file (ADR 0013). `reject` blocks
    // suspicious skills outright; `review` asks a human through approvals.
    scan: z
      .object({
        enabled: z.boolean().default(true),
        onSuspicious: z.enum(['review', 'reject']).default('review'),
        // Also ask a model about new skill content. Needs the
        // SPLICEDOCK_SKILLS_JUDGE_* env; startup fails without it.
        semantic: z.boolean().default(false),
      })
      .strict()
      .prefault({}),
    // Upload of skill bundles from the admin WebUI. Off by default: it needs a
    // WRITABLE mount of the skills directory, which lets the gateway change
    // content served to every agent. Needs `scan.enabled` (suspicious uploads are
    // held for review). `dir` must be one of `dirs` (default: the first one).
    upload: z
      .object({
        enabled: z.boolean().default(false),
        dir: z.string().min(1).optional(),
      })
      .strict()
      .prefault({}),
    // Agent-authored skill roots (ADR 0015). A skill's origin comes only from
    // the root it was loaded from: `import.dir` -> import, `learn.dir` -> learn.
    // Each must be one of `dirs`, the two must differ, and `scan.enabled` must
    // be on: such skills are always held for review, even when the scan is clean.
    import: agentRootSchema,
    learn: agentRootSchema,
    // ADR 0019 tuning and operator overrides; the feature itself is the runtime
    // toggle `skills.discoveryHints`, off by default.
    discoveryHints: skillHintsConfigSchema.optional(),
  })
  .strict()
  .superRefine((skills, ctx) => {
    refineUpload(skills, ctx);
    refineAgentRoots(skills, ctx);
  })
  .prefault({});

export const splicedockConfigSchema = z.object({
  observability: observabilitySchema,
  // MCP Guard (ADR 0017). Off by default: with it off, behaviour is identical to before.
  mcp_guard: z.object({
    enabled: z.boolean().default(false),
    /** Namespaces of `http` and `cli` tools, or names of CLIs, that read sensitive data. `corp` includes `corp__db`. */
    sensitive_namespaces: z.array(z.string()).default([]),
    /** How long the caller of such a tool can call no MCP server. */
    sensitivity_ttl_ms: z.number().int().positive().default(3_600_000),
    /** How long a call that changes something counts as one that comes after text from outside (ADR 0024). */
    outside_text_ttl_ms: z.number().int().positive().default(3_600_000),
    /** Dockwatch sources that must have a fresh snapshot before any mcp_proxy admission. Empty = gate off. */
    indicator_sources: z.array(z.string().min(1)).default([]),
    /** Max age of the newest snapshot of each indicator source. */
    indicator_max_age_ms: z.number().int().positive().default(86_400_000),
    /** Built-in Dockwatch feed providers; their sources join `indicator_sources` automatically. */
    feeds: z.array(z.discriminatedUnion('type', [
      z.object({ type: z.literal('certpl'), base_url: z.url().default('https://hole.cert.pl') }),
      z.object({
        type: z.literal('threatcafe'), base_url: z.url().default('https://threat.cafe'),
        /** Pinned Ed25519 SPKI PEM; never fetched from the feed origin. */
        public_key_pem: z.string().min(1), key_id: z.string().min(1),
      }),
      z.object({
        type: z.literal('urlhaus'),
        /** https only: the Auth-Key is sent as a header and must never travel in clear. */
        base_url: z.url({ protocol: /^https$/ }).default('https://urlhaus-api.abuse.ch'),
        /** Env var holding the abuse.ch Auth-Key; the key itself never lives in config. */
        auth_key_env: z.string().min(1).default('SPLICEDOCK_URLHAUS_AUTH_KEY'),
      }),
    ])).default([]).superRefine((feeds, ctx) => {
      // One entry per provider type: the type is the Dockwatch source, so duplicates would share a
      // snapshot stream, a refresh timer and a kick slot (and, for urlhaus, a single Auth-Key).
      const seen = new Set<string>();
      feeds.forEach((e, i) => {
        if (seen.has(e.type)) {
          ctx.addIssue({ code: 'custom', path: [i], message: `at most one ${e.type} feed entry is allowed (entries of one type share a source, a refresh timer and, for urlhaus, the Auth-Key)` });
        }
        seen.add(e.type);
      });
    }),
    feed_refresh_ms: z.number().int().min(60_000).default(3_600_000),
    /** Optional curated starter-pack sources seeded once on boot (false by default; or SPLICEDOCK_DOCKWATCH_STARTER_PACK=true). */
    starter_pack: z.union([z.boolean(), z.array(z.enum(STARTER_PACK_IDS))]).default(false),
    /** Declarative deployment-specific Dockwatch sources (ADR 0018), seeded once on boot when absent from DB. */
    custom_sources: z.array(z.strictObject({
      definition: sourceDefinitionSchema,
      mode: z.enum(['audit', 'review', 'block']).default('audit'),
      active: z.boolean().default(true),
    })).default([]),
  }).prefault({}),
  skills: skillsConfigSchema,
  server: z
    .object({
      port: z.number().int().min(1).max(65535).default(8788),
      // Interface the MCP endpoint binds to. Unset keeps Node's default (every
      // interface), which is what container and Kubernetes deployments need.
      host: z.string().min(1).optional(),
      admin_port: z.number().int().min(1).max(65535).default(8789),
      // Interface the admin API binds to. The default listens on every
      // interface; outside a container, set 127.0.0.1 unless a reverse proxy on
      // another host must reach it.
      admin_host: z.string().min(1).default('0.0.0.0'),
      admin_token_env: z.string().default('SPLICEDOCK_ADMIN_TOKEN'),
      // Env var holding the bearer token required to scrape /metrics. If that
      // env var is unset or empty, /metrics stays unauthenticated.
      metrics_token_env: z.string().default('SPLICEDOCK_METRICS_TOKEN'),
      // Default true: POST /mcp requires a valid profile-token bearer and ?profile=
      // is ignored. Set false to opt back in to the legacy, unauthenticated ?profile= path.
      require_profile_token: z.boolean().default(true),
      // Largest JSON-RPC request body POST /mcp accepts, in bytes. Larger bodies get
      // 413 and a warn log with the declared size. Default 8 MiB, at most 64 MiB.
      max_request_bytes: z
        .number()
        .int()
        .min(64 * 1024)
        .max(64 * 1024 * 1024)
        .default(8 * 1024 * 1024),
      // Optional named admin tokens. The legacy admin_token_env keeps working
      // and maps to the fixed identity "admin".
      admin_tokens: z
        .array(adminTokenSchema)
        .default([])
        .refine(a => new Set(a.map(t => t.name)).size === a.length, { message: 'admin_tokens names must be unique' }),
      // How long a browser stays signed in to the admin UI. The cookie holds the
      // admin token, so a long time is for browsers that nobody else uses.
      admin_session_hours: z.number().int().min(1).max(720).default(8),
      shadow: removedKey('server.shadow', 'nothing: System 1 shadow mode was removed; delete the key', 'removed', '7.2.0'),
      breaker: z.object({
        enabled:z.boolean().default(true), mode:z.enum(['observe','enforce']).default('observe'),
        window_seconds:z.number().int().positive().max(3600).default(60),
        deny_threshold:z.number().int().positive().max(1000000).default(10),
        cooldown_seconds:z.number().int().positive().max(86400).default(1800),
        half_open_probes:z.number().int().positive().max(100).default(3),
        scopes:z.array(z.string().regex(/^(global|profile:[a-zA-Z0-9_-]+|token)$/)).max(100).default(['global']),
        read_allowlist:z.array(z.object({tool:z.string(),argv:z.array(z.string())}).strict()).max(100).default([]),
      }).strict().prefault({}),
      consent: z.object({
        enabled:z.boolean().default(true),
        hardware_roots:z.array(z.string().min(1)).default([]),
        strong_default_tools: removedKey('server.consent.strong_default_tools', 'policy.<tool>.require_strong: true'),
        rp_id:z.string().min(1).optional(), origin:z.string().url().optional(),
        approval_ttl_seconds:z.number().int().positive().max(600).default(600),
        link_ttl_seconds:z.number().int().positive().max(600).default(600),
        max_attempts:z.number().int().positive().max(3).default(3),
        rate_limit_per_minute:z.number().int().positive().default(10),
        // Never had an effect. It still loads, and `ignoredKeys` names it.
        min_human_latency_ms:z.unknown().optional(),
        weak:z.object({enabled:z.boolean().default(false),ttl_seconds:z.number().int().positive().default(120),max_attempts:z.number().int().positive().default(3)}).strict().prefault({}),
      }).strict().refine(c=>!c.origin || (new URL(c.origin).origin===c.origin && new URL(c.origin).protocol==='https:' && !!c.rp_id && (new URL(c.origin).hostname===c.rp_id || new URL(c.origin).hostname.endsWith('.'+c.rp_id))),{message:'consent origin must be HTTPS and bound to rp_id'}).refine(c=>!c.rp_id || !!c.origin,{message:'consent rp_id requires origin'}).transform(({min_human_latency_ms:_unused,...consent})=>consent).prefault({}),
      token_policy: z.object({
        max_ttl_seconds: z.number().int().positive().max(2592000).default(2592000),
        default_ttl_seconds: z.number().int().positive().max(2592000).default(2592000),
        touch_interval_seconds: z.number().int().positive().default(60),
        inactivity_days: z.number().int().positive().default(30),
        inactivity_mode: z.enum(['observe', 'enforce']).default('observe'),
        sweep_interval_seconds: z.number().int().positive().max(86400).default(3600),
      }).strict().refine(p => p.default_ttl_seconds <= p.max_ttl_seconds).prefault({}),
      vault: z.object({
        timeout_ms: z.number().int().positive().max(60000).default(3000),
        fail_closed_auth: z.literal(true).default(true),
        fail_closed_destructive: z.literal(true).default(true),
        read_cache_seconds: z.literal(0).default(0),
      }).strict().prefault({}),
      cli_whitelist: z.array(z.string()).default([]),
      // Hostnames (exact, or `*.suffix`) that admin-API/wizard-created mcp_proxy
      // upstreams may point at. Deny-by-default: an operator-entered service_dns
      // makes the gateway connect to that host (SSRF). YAML upstreams are exempt.
      mcp_upstream_allowlist: z.array(z.string().min(1)).default([]),
    }).strict()
    .prefault({}),
  broker: removedKey('broker', 'nothing: the built-in broker was removed; delete the key', 'removed'),
  profiles: z.record(z.string(), profileSchema).prefault({}),
  credential_providers: z.record(providerNameSchema, credentialProviderSchema).prefault({}),
  credential_storage: credentialStorageSchema,
  // Access policy that applies to ANY profile without its own
  // `profiles.<p>.policy.<tool>` entry, including runtime-created profiles.
  policy_defaults: accessPolicyMapSchema.prefault({}),
  tools: z.array(toolSchema).default([]),
});

export type SplicedockConfig = z.infer<typeof splicedockConfigSchema>;
export type ToolConfig = z.infer<typeof toolSchema>;
export type McpProxyToolConfig = z.infer<typeof mcpProxyToolSchema>;
export type HttpToolConfig = z.infer<typeof httpToolSchema>;
export type CliToolConfig = z.infer<typeof cliToolSchema>;
export type CliPassthroughToolConfig = z.infer<typeof cliPassthroughToolSchema>;
export type CliToolPolicy = z.infer<typeof cliToolPolicySchema>;
export type ToolAccessPolicy = z.infer<typeof toolAccessPolicySchema>;
export type ProfileConfig = z.infer<typeof profileSchema>;
export type SkillsConfig = z.infer<typeof skillsConfigSchema>;
export type SkillHintsConfigInput = z.input<typeof skillHintsConfigSchema>;
export type CredentialSource = z.infer<typeof credentialSourceSchema>;
export type CredentialProviderConfig = z.infer<typeof credentialProviderSchema>;
export type CredentialStorageConfig = z.infer<typeof credentialStorageSchema>;
export type CommandProviderConfig = z.infer<typeof commandProviderSchema>;
