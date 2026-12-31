# Observability

Splicedock exposes Prometheus metrics, structured JSON logs and, optionally, OpenTelemetry traces. This page covers the configuration, the metric and log reference, and how to wire them into Grafana, Prometheus, Loki and Grafana Alloy. All hosts below are placeholders.

| Signal | Transport | Default | Switch |
|--------|-----------|---------|--------|
| Metrics | Prometheus scrape of `GET /metrics` on the admin port (default `8789`) | on | `SPLICEDOCK_METRICS_TOKEN` for auth |
| Logs | One JSON object per line on stdout | on, level `info` | `observability.logging`, `SPLICEDOCK_LOG_LEVEL`, `SPLICEDOCK_LOG_FORMAT` |
| Traces | OTLP/HTTP export | **off** | `observability.otlp.enabled` |

OTLP covers traces only. Metrics stay on Prometheus.

## Configuration

The logging and tracing settings live in one optional `observability` block. A config without it behaves as the defaults below.

```yaml
observability:
  logging:
    level: info        # debug | info | warn | error
    format: json       # json | pretty
  otlp:
    enabled: false
    endpoint: http://otel-collector.example.internal:4318   # optional; env var wins
    endpoint_env: OTEL_EXPORTER_OTLP_ENDPOINT
    headers_env: OTEL_EXPORTER_OTLP_HEADERS
    service_name: splicedock
    sample_ratio: 1    # 0..1, head sampling of new traces
```

| Key | Default | Meaning |
|-----|---------|---------|
| `observability.logging.level` | `info` | Lines below this level are dropped. |
| `observability.logging.format` | `json` | `json` for machines, `pretty` for a terminal. |
| `observability.otlp.enabled` | `false` | Turns trace export on. Without an endpoint it stays off and logs a warning. |
| `observability.otlp.endpoint` | unset | Collector base URL. `/v1/traces` is appended unless already present. |
| `observability.otlp.endpoint_env` | `OTEL_EXPORTER_OTLP_ENDPOINT` | Env var that overrides `endpoint`. |
| `observability.otlp.headers_env` | `OTEL_EXPORTER_OTLP_HEADERS` | Env var holding headers as `key=value,key=value`. Values can be percent-encoded, such as `Authorization=Basic%20<token>`. |
| `observability.otlp.service_name` | `splicedock` | The `service.name` resource attribute. |
| `observability.otlp.sample_ratio` | `1` | Fraction of root traces sampled; child spans follow their parent. |

Environment overrides for logging, applied over the config file:

| Variable | Values |
|----------|--------|
| `SPLICEDOCK_LOG_LEVEL` | `debug`, `info`, `warn`, `error` (case-insensitive) |
| `SPLICEDOCK_LOG_FORMAT` | `json`, `pretty` (case-insensitive) |

With any other value the config file applies, and a warning at the start says so.

OTLP header values (for example an `Authorization` bearer token) are read **only from the environment**, never from the config file. Keep them in a Kubernetes Secret and inject them as an env var:

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector.example.internal:4318
export OTEL_EXPORTER_OTLP_HEADERS='Authorization=Bearer <token-from-secret>'
```

An endpoint must start with `http://` or `https://`. With another one tracing stays off and a warning at the start says so. When the collector refuses the traces or does not answer, the log has `traces do not reach the collector` with the reason, once until they arrive again. The spans of that time are lost.

On shutdown Splicedock flushes pending spans, waiting at most 5 seconds so a dead collector cannot block exit.

### Spans

Each call that reaches a tool produces one `tool.call` span. In a Code Mode script, each inner call has its own span. Built-in tools and calls that are refused before they reach the tool have none. A failed call sets the span status to `ERROR`.

Arguments and results are not span attributes. When a call throws, the span holds the error message, and an upstream can repeat an argument in that message.

## Metrics reference

`GET /metrics` is served on the admin port. Process and Node.js runtime metrics (`process_*`, `nodejs_*`) from `prom-client` are included.

Label values are bounded. `upstream` is the tool's namespace from the configuration and `tool` is a registered tool name (for `mcp_proxy`, a name from the upstream's tool list). Neither comes from caller input. Arguments, tokens and request IDs are never labels. The `splicedock_cli_*` metrics count calls of every tool type and use the config entry name, for example `notes`.

### Tool calls and upstreams

| Metric | Type | Labels |
|--------|------|--------|
| `splicedock_tool_call_duration_seconds` | histogram | `upstream`, `tool` |
| `splicedock_tool_call_errors_total` | counter | `upstream`, `tool`, `kind` |
| `splicedock_upstream_connect_duration_seconds` | histogram | `upstream` |
| `splicedock_upstream_connect_failures_total` | counter | `upstream` |

`kind` is `tool_error` (the call returned an error result, which includes CLI calls that policy denied or held for approval) or `exception` (the call failed or got no answer). Calls that an `args` rule denied or held are not counted.

`splicedock_upstream_connect_failures_total` counts only failed first connections. When a connected upstream goes down, its calls count in `splicedock_tool_call_errors_total` and failed refreshes in `splicedock_refresh_failures_total`.

| Metric | Type | Labels |
|--------|------|--------|
| `splicedock_refresh_success_total` | counter | `upstream` |
| `splicedock_refresh_failures_total` | counter | `upstream` |

### Auth and tokens

| Metric | Type | Labels |
|--------|------|--------|
| `splicedock_profile_selection_total` | counter | `source` |
| `splicedock_auth_total` | counter | `result` |
| `splicedock_token_lifecycle_total` | counter | `event` |
| `splicedock_tokens_active` | gauge | none |
| `splicedock_vault_requests_total` | counter | `outcome` |
| `splicedock_failclosed_active` | gauge | none |

### Policy and approvals

| Metric | Type | Labels |
|--------|------|--------|
| `splicedock_policy_decisions_total` | counter | `tool`, `profile`, `decision`, `rule` |
| `splicedock_approvals_total` | counter | `tool`, `event` |
| `splicedock_approvals_pending` | gauge | none |
| `splicedock_skill_events_total` | counter | `event` |
| `splicedock_skill_reads_total` | counter | `skill`, `profile`, `outcome`, `via` |
| `splicedock_skill_hints_total` | counter | `surface`, `skill` |
| `splicedock_mcp_guard_events_total` | counter | `event` |
| `splicedock_changes_after_outside_text_total` | counter | `source`, `kind` |
| `splicedock_approval_grant_used_total` | counter | `tool`, `verb` |
| `splicedock_consent_total` | counter | `level`, `event` |
| `splicedock_consent_latency_seconds` | histogram | `level` |
| `splicedock_cli_calls_total` | counter | `tool`, `decision` |
| `splicedock_cli_deny_total` | counter | `tool`, `rule` |
| `splicedock_cli_last_duration_ms` | gauge | `tool` |

### Circuit breaker

| Metric | Type | Labels |
|--------|------|--------|
| `splicedock_breaker_state` | gauge | `scope` |
| `splicedock_breaker_transitions_total` | counter | `scope`, `to` |
| `splicedock_breaker_would_trip_total` | counter | `scope` |
| `splicedock_breaker_forced_approvals_total` | counter | `scope` |
| `splicedock_breaker_escalations_total` | counter | none |
| `splicedock_breaker_events_total` | counter | `event`, `scope` |

Counters reset on restart, so use `rate()` or `increase()`, never raw values.

`splicedock_skill_events_total` counts skill scanner hold-backs and review decisions. `event` is one of
`scan_blocked`, `scan_pending_review`, `review_approved`, `review_rejected`. A scan event is counted once
per skill content digest, not once per refresh. The deduplication set lives in memory and is bounded
(it resets after 10,000 entries), so the guarantee is per process and best effort. This metric's label never carries a skill name.

`splicedock_skill_reads_total` counts reads of a skill's `SKILL.md`. `via="resource"` is MCP `resources/read`;
`via="tool"` is the built-in `skills__get`, `skills__bundle`, or `skills__read` on the `SKILL.md` itself. Reading a
supporting file, listing a skill directory, or calling `skills/get` does not count, except that a failed
`resources/read` of a supporting file does. `skill` is the skill's registry path
(for example `acme/refunds`), so cardinality is bounded by the catalog size. A URI that names no known skill, and every failed read
through a tool, is counted under `skill="unknown"`, so a client cannot create new series by guessing paths. `outcome` is one of `ok`, `not_found`,
`integrity`, `not_ready`. The counter is per pod, so sum it across replicas in the query, for example
`sum by (skill) (increase(splicedock_skill_reads_total{outcome="ok"}[24h]))`.

`splicedock_changes_after_outside_text_total` counts calls that change something after an agent got text that others have written
([Changes after text from outside](https://docs.splicedock.dev/guard.html#outside-text)). `source` is the MCP server, the namespace or the
CLI of the configuration that the text came from. `kind` is `counted` (the call ran, and would have waited), `held` (it waits for a person)
or `script` (it ran in a Code Mode script that had read the text itself). A held call counts once, however often the agent asks for it, but
each replica counts for itself. The Guard page shows the same numbers per tool from a database table, `mcp_change_counts`, which keeps
them for 90 days.

The admin **Overview** and **Skills** pages show the same reads (`outcome="ok"` only) from a database table,
`skill_usage`, so the figures survive restarts and add up across replicas. Each pod batches its counts in memory and
writes them every 30 seconds in hourly buckets, which are pruned after 30 days. A pod that is killed before its next
write loses up to 30 seconds of reads. A commit whose acknowledgement is lost can count one batch twice. Both errors
are small and accepted; use the Prometheus counter when you need exact rates.

## Logs

Logs go to stdout, one JSON object per line. The key names are stable:

```json
{"timestamp":"2026-01-01T12:00:00.000Z","level":"info","message":"tool call","request_id":"d883bea7-545","tool":"alpha__search","profile":"coding","agent":"coding","driver":"mcp_proxy","duration_ms":42}
```

| Field | Present | Meaning |
|-------|---------|---------|
| `timestamp` | always | ISO-8601 UTC. |
| `level` | always | `debug`, `info`, `warn`, `error`. |
| `message` | always | Short event text. |
| `request_id` | tool calls | One id per tool call. The audit entry of an `http`, `cli` or `mcp_proxy` call has the same id. |
| `tool` | tool calls | Registered tool name, `namespace__name`. |
| `profile`, `agent` | tool calls | The caller's profile and agent label. |
| `driver` | tool calls | `http`, `mcp_proxy`, `cli_passthrough`, and so on. |
| `duration_ms` | tool calls | Wall time of the call. |
| `error` | failed calls | `tool_error` or `exception`. |
| `rule` | CLI policy lines | The rule that fired. |

Skill scans and reviews each write one log line. Retention is your log pipeline's job.

| Message | Fields |
|---------|--------|
| `skill scan outcome` | `skill_path`, `digest`, `outcome` (`blocked` or `pending_review`), `rule_ids`. |
| `skill review decision` | `skill_path`, `digest`, `decision` (`approved` or `rejected`), `decided_by`. |

Neither carries file content or finding excerpts.

These warning lines help explain refused MCP requests:

| Message | Fields |
|---------|--------|
| `mcp guard denied call` | `tool`, `reason`, `rule_ids`, `subject` (for `reason="not-admitted"` the audit rule is `mcp_guard.not_admitted <subject>`). For `reason="evidence-stale"` also `cause` (`revision`: since the admission a Dockwatch source moved to a new revision, or a custom source to another mode, and the server could not be checked again; `snapshot`: a source snapshot is missing or older than `indicator_max_age_ms`) and `stale_sources`, the source names involved, when known. |
| `mcp guard blocked result` | `tool`, `reason` (`result-too-large`, `unsupported-content` or `result-secret`). The audit rule is `mcp_guard.<reason>`. |
| `mcp guard has no hooks` | `reason`, `effect`. Once at the start: `hooks/hooks.wasm` is missing or does not run, so a result with a credential is blocked instead of masked, reviews do not say what to read first, and each new tool counts as one that changes something. What is new in a server that was approved before is still shown. |
| `mcp guard cannot read the list of secrets` | `variable`, `file`. Once at the start: the file in `SITO_ALWAYS_SECRET_FILE` cannot be read. Masking works without it. |
| `mcp guard skipped a part of the list of secrets` | `variable`, `wrong`, the lines that make no sense. The others count. |
| `mcp guard could not mask` | `reason` (for example `hooks_timeout`), `effect`. At most once a minute. |
| `mcp guard read a server without the language model` | `reason` (`slow`: the time was over before all passages were read; `hooks_failed`: `hooks/meaning.bin` is missing or belongs to another version; or for example `hooks_timeout`), `effect`. The review shows what the small network picked. At most once a minute. |
| `mcp guard could not look at tools` | `reason`, `effect`. The hooks failed or took too long, so each new tool of an MCP server counts as one that changes something. They are looked at again at the next refresh. At most once a minute. |
| `mcp guard could not keep the tools of a server` | `subject`, `error`. The database refused it. While changes are held, a tool that is not in the list counts as a change. |
| `mcp guard could not keep what was approved about the tools of a server` | `subject`, `error`. The server is approved, but its list still has to be confirmed on the Guard page. |
| `mcp guard could not tell what comes after text from outside` | `reason`, `effect`. The database could not be read or written. While changes are held, each of them waits, and a result with text from outside is withheld (audit rule `mcp_guard.outside_text_unmarked`). Otherwise nothing is counted. At most once a minute. |
| `mcp guard discarded late result` | `tool`, `reason` (`not-admitted`), `cause` (`not-admitted`, `generation-changed`, `evidence-stale` or `guard-unavailable`), `subject` (for example `mcp_proxy:<name>`). The call may already have reached the upstream and taken effect, although no result was returned. The audit rule is `mcp_guard.not_admitted:<cause> <subject>`. |
| `mcp request failed` | `status`, `error_type`. For a 413 (`entity.too.large`) also `declared_bytes` (the request's `Content-Length`) and `limit_bytes` (`server.max_request_bytes`). |

These lines are about secrets in results and calls. They have level `info` and never contain a secret:

| Message | Fields |
|---------|--------|
| `mcp guard masked result` | `tool`, `masked`, the number of placeholders in the result. |
| `mcp guard lets secrets through` | `upstreams`. Once at the start: the servers with `allow_secrets: true`. Their results are not masked. |
| `mcp guard saw secrets in arguments` | `subject`, `count`. sito found secrets in the arguments of a call that no pattern knows. The call was sent. |

These lines are about changes after text from outside. They have level `info`:

| Message | Fields |
|---------|--------|
| `mcp guard saw a change after text from outside` | `tool`, `source`, `kind`, `profile`, as in the metric `splicedock_changes_after_outside_text_total`. |
| `MCP server tools confirmed` | `actor`, `subject`, `changing` (how many tools change something), `outside_text`. A person has saved the list of a server on the Guard page. |

These lines are about policy and configuration:

| Message | Fields |
|---------|--------|
| `cli_passthrough policy deny` | `tool`, `rule`, `argv_len`. A `cli` rule denied the call or held it for approval. |
| `args policy deny` | `tool`, `rule`, `argv_len`. An `args` rule denied the call. With the rule `outside_text`, the call changes something after text from outside and cannot wait for a person. |
| `approval pending` | `id`, `tool`, `profile`, `rule`, `expires_at`. A new approval waits for a person. |
| `config keys ignored` | `keys`, for example `tools.gh.require_strong`. The configuration has keys that the gateway does not know, so they have no effect. Look for a typing error or a key in the wrong place. |
| `traces do not reach the collector` | `error`. The OTLP collector refuses the traces or does not answer. `traces reach the collector again` follows when that is over. |
| `config tools share a name, the last one is used` | `names`. Two entries under `tools` have the same name. |
| `refresh_names_taken` | `upstream`, `tools`. These tools of an MCP server are left out, because an `http` or CLI tool has the name, or because it belongs to a server with a longer name. |
| `breaker storage failed` | `mode`, `error`. The circuit breaker cannot read or write its state. In `enforce` mode CLI passthrough calls are refused. |

`argv_len` is a count. Argument values are not in these lines.

The time key is `timestamp` and the text key is `message`, not `ts` and `msg`. Map them in your collector (see below) if your pipeline expects other names.

Use `format: pretty` locally. Keep `json` anywhere a collector reads the output.

## Prometheus

### Authentication

`/metrics` is open unless the environment variable named by `server.metrics_token_env` (default `SPLICEDOCK_METRICS_TOKEN`) is set. When set, every scrape must send `Authorization: Bearer <token>`; otherwise the response is `401`. Use a dedicated token, separate from admin tokens.

### Scrape config

```yaml
scrape_configs:
  - job_name: splicedock
    metrics_path: /metrics
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/secrets/splicedock-metrics-token
    static_configs:
      - targets: ['splicedock.example.internal:8789']
```

### ServiceMonitor

For the Prometheus Operator. The Service must have the label `app.kubernetes.io/name: splicedock`, be in the namespace `splicedock` and expose the admin port by name. The Secret holds the same value as `SPLICEDOCK_METRICS_TOKEN`.

```yaml
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: splicedock
  namespace: monitoring
spec:
  selector:
    matchLabels:
      app.kubernetes.io/name: splicedock
  namespaceSelector:
    matchNames: [splicedock]
  endpoints:
    - port: admin
      path: /metrics
      interval: 30s
      authorization:
        type: Bearer
        credentials:
          name: splicedock-metrics-token
          key: token
```

A `PodMonitor` works the same way with `podMetricsEndpoints` and the container port name. With several replicas, scrape every pod, not a load-balanced address.

### Sample PromQL

```promql
# Tool call rate by upstream
sum by (upstream) (rate(splicedock_tool_call_duration_seconds_count[5m]))

# p95 latency per upstream
histogram_quantile(0.95, sum by (le, upstream) (rate(splicedock_tool_call_duration_seconds_bucket[5m])))

# Error ratio per upstream
sum by (upstream) (rate(splicedock_tool_call_errors_total[5m]))
  / sum by (upstream) (rate(splicedock_tool_call_duration_seconds_count[5m]))

# Errors by kind
sum by (kind) (increase(splicedock_tool_call_errors_total[1h]))

# Upstreams whose tool list could not be refreshed
sum by (upstream) (increase(splicedock_refresh_failures_total[15m]))

# Policy denials by rule
sum by (rule) (increase(splicedock_policy_decisions_total{decision="deny"}[1h]))

# Approvals waiting for a person
splicedock_approvals_pending
```

## Loki with Grafana Alloy

Alloy tails the container logs, parses the JSON and promotes only low-cardinality fields to labels. Everything else stays in the log line, where LogQL can still filter it. Never make `request_id`, `tool`, `profile` or `duration_ms` a label: they would multiply the number of streams.

```alloy
discovery.kubernetes "pods" {
  role = "pod"
  namespaces { names = ["splicedock"] }
}

discovery.relabel "splicedock" {
  targets = discovery.kubernetes.pods.targets

  // Keep only the Splicedock pods (adjust the label to match your manifest).
  rule {
    source_labels = ["__meta_kubernetes_pod_label_app_kubernetes_io_name"]
    regex         = "splicedock"
    action        = "keep"
  }

  // The queries below filter on app="splicedock", so create that label.
  rule {
    target_label = "app"
    replacement  = "splicedock"
  }
}

loki.source.kubernetes "splicedock" {
  targets    = discovery.relabel.splicedock.output
  forward_to = [loki.process.splicedock.receiver]
}

loki.process "splicedock" {
  stage.json {
    expressions = {
      level     = "level",
      message   = "message",
      timestamp = "timestamp",
      tool      = "tool",
    }
  }

  stage.timestamp {
    source = "timestamp"
    format = "RFC3339Nano"
  }

  // Only the level becomes a label.
  stage.labels {
    values = { level = "" }
  }

  // Queryable but not indexed.
  stage.structured_metadata {
    values = { tool = "" }
  }

  forward_to = [loki.write.default.receiver]
}

loki.write "default" {
  endpoint {
    url = "http://loki.example.internal:3100/loki/api/v1/push"
  }
}
```

### Sample LogQL

```logql
# Gateway warnings and errors (a failed tool call is an `info` line; see the next query)
{app="splicedock", level=~"warn|error"}

# Failed tool calls
{app="splicedock"} | json | message="tool call" | error != ""

# One tool call by its id
{app="splicedock"} | json | request_id="d883bea7-545"

# Slow calls over one second
{app="splicedock"} | json | message="tool call" | duration_ms > 1000

# Error rate by tool
sum by (tool) (rate({app="splicedock"} | json | message="tool call" | error != "" [5m]))

# CLI calls that policy denied or held for approval (`args` rules write no log line; use the metric)
{app="splicedock"} | json | message="cli_passthrough policy deny"
```

## Minimal dashboard

| Panel | Query | Type |
|-------|-------|------|
| Tool calls per second | `sum by (upstream) (rate(splicedock_tool_call_duration_seconds_count[5m]))` | time series |
| p95 tool latency | `histogram_quantile(0.95, sum by (le, upstream) (rate(splicedock_tool_call_duration_seconds_bucket[5m])))` | time series |
| Error ratio | errors divided by calls, per upstream | time series, threshold at 5% |
| Errors by kind | `sum by (kind) (increase(splicedock_tool_call_errors_total[1h]))` | bar gauge |
| Upstream refresh failures | `sum by (upstream) (increase(splicedock_refresh_failures_total[15m]))` | stat |
| Pending approvals | `splicedock_approvals_pending` | stat, alert above 0 for 5 minutes (a request expires after 10 minutes by default) |
| Policy denials | `sum by (rule) (increase(splicedock_policy_decisions_total{decision="deny"}[1h]))` | table |
| Recent warnings and errors | `{app="splicedock", level=~"warn\|error"}` | logs |
| Slow calls | `{app="splicedock"} \| json \| duration_ms > 1000` | logs |
