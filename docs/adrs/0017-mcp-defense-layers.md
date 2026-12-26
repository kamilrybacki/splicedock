# ADR 0017 — MCP defense layers, Dockwatch and policy simulation

**Proposed · 2026-12-14 · Splicedock**
Related decisions include ADR 0013 on durable reviews and the service boundaries in `docs/architecture.md`. This proposal defines intended behavior. Component names describe integration points to verify during implementation.

## Context

Splicedock needs to assess remote and managed MCP servers as their advertised capabilities, executable artifacts and external evidence change. A human review can become stale even when the server configuration stays the same. Operators also need to test policy changes against past assessments without invoking tools or affecting live access.

This revision consolidates the design decisions for implementation planning. It supersedes the brainstorming questions in the earlier draft. The ADR remains proposed pending repository review. It does not assert that the described features are deployed.

## Agreed scope

| Decision | Implementation consequence |
|---|---|
| Release remote MCP protection and Dockwatch together | One activation gate covers discovery, direct calls, Code Mode, evidence freshness and revocation across replicas. |
| Keep Dockwatch inside Splicedock | Give `src/services/dockwatch/` its own ports, migrations, jobs and lifecycle. Use SQL for durable state and immutable in-memory indexes for matching. |
| Collect external evidence selectively | Mirror selected OSINT feeds, enrich public identifiers on demand outside the call path and retain evidence behind decisions. |
| Compose pure checks and gates | Separate deterministic rules, correlation, weighted scoring and optional AI escalation from all external effects. Extend the registry without editing the evaluator. |
| Support operator-authored rules | Design for versioned expression snippets, fixtures and controlled promotion. The restricted expression interpreter in Section 6 is the proposed implementation. |
| Make policy changes explainable | Capture replay inputs from Phase 1. Use the Splicedock Admin theme for editing, historical comparisons and inspection of individual decisions. |

## Decision

Splicedock will publish and invoke MCP tools only through a single admission service. The service authorizes a particular upstream identity, capability set and policy revision. A reviewer can accept specified findings for that combination. Every dispatch and every result release must still pass current policy.

**Ship remote admission and Dockwatch together.** The first release combines protocol inspection, durable reviews and continuous reassessment for `mcp_proxy`. A manifest change or confirmed critical finding against an upstream must withdraw it consistently from direct calls and Code Mode. The first managed release runs pinned OCI images without external network access. Other packaging formats, network access and runtime adapters are incremental extensions.

| Boundary | Remote `mcp_proxy` | Managed `mcp_sandbox` |
|---|---|---|
| Discovery, dispatch and result release | Required | Required |
| Artifact evidence | Optional, marked unverified unless bound to deployment | Required for the exact executable closure |
| Runtime isolation and outbound traffic | Owned by remote operator | Enforced by the selected runtime |
| Dockwatch (advisories & indicators) | Required local indicator checks and package checks where identity is known | Required local evidence for supported artifacts |
| Revocation | Withdraw tools and close Splicedock connections | Also revoke runtime access and request termination |

A remote service can change behavior while advertising the same manifest. A matching digest establishes continuity of the advertised interface. It gives no assurance about the code behind that endpoint. A remote operator routing traffic through our proxy must independently enforce that route.

## 1. What receives approval

Use a stable upstream ID scoped to the Splicedock instance (with profile-level access and policy bindings matching `src/services/profiles/`). Names are display labels. Construct a versioned subject digest from canonical JSON containing these fields.

- **Identity** includes driver, configured endpoint or runtime identity, authenticated peer policy, effective profile and authorization scope. Use credential references and scope revisions. Exclude secret values.
- **Capabilities** include negotiated protocol version, enabled methods and the exact client-visible manifest digest.
- **Execution** includes the immutable artifact closure, platform, entrypoint, mounts, environment references and egress policy for managed servers. Record absent remote evidence explicitly.
- **Policy** includes the effective guard configuration, rule versions, canonicalization version and required evidence sources.

Keep three distinct records.

| Record | Purpose |
|---|---|
| Assessment | Immutable evidence for one subject, with check coverage, source revisions, expiry, findings and their scope |
| Review | Durable human decision bound to the subject and a digest of reviewable findings, including rule IDs, severity, affected objects and evidence references |
| Admission | Current upstream state, subject, assessment reference, revocation generation and expiry |

Feed timestamps and refresh IDs belong to the assessment. A refresh with identical material findings should leave a valid review intact. A new reviewable finding changes the review key even if advertised tools are unchanged. Changing permissions or executable content changes the subject. Preserve previous records for audit.

Use the ADR 0013 approval channel with system identity `system:mcp-review`, authenticated operator consent and an expiring request. Show a bounded diff, affected capabilities and reason codes. Escape untrusted text, remove control characters for display and keep payloads out of notifications. At commit, compare the pending request, subject, findings and generation atomically inside the guard's review repository transaction; the approval service's `onDecision` callback runs after the decision and cannot provide this guarantee. Reject stale decisions. Expiring a notification cannot erase a durable decision.

## 2. Decision order

Evaluate the first applicable row. Apply the action to the affected object. A bad argument blocks that call. A compromised executable invalidates the entire upstream.

| Condition | Action | Recovery |
|---|---|---|
| Confirmed critical finding (`dangerous`) or active revocation | Deny immediately, quarantine affected upstream when evidence concerns the server | Remove the cause, reassess and explicitly reactivate |
| Missing, expired, failed or incomplete required check | Hold affected operation, withhold publication if admission evidence is incomplete | Obtain valid evidence and retry assessment |
| Rejected subject or findings | Deny | Explicitly reopen review or propose a changed subject |
| First registration, changed subject or new `suspicious` findings | Hold entire candidate for review | Approve the exact candidate or reject |
| Complete, current assessment and matching approval | Admit subject, subject to per-call checks | Reassess on change or expiry |

`clean` means no findings within the recorded coverage. A timeout has no clean verdict. Optional enrichment failures are visible in diagnostics. An unavailable approval channel leaves pending requests pending. Loss of authoritative admission state stops dispatch and release.

**Rollout.** Existing YAML proxies start as `standard`. New and dynamically registered servers start as `untrusted`. All active routes enforce the table. `trusted` requires explicit configuration and never exempts a server from admission. `observe` runs candidate rules alongside the enforcing policy on already admitted traffic. It cannot authorize traffic or launch a sandbox. Before migration, generate a read-only inventory and review the baseline per upstream. Keep unreviewed routes disabled at cutover.

## 3. Discovery, publication and revocation

### Build one manifest

1. Collect every page of each enabled discovery list under the same authorization scope. Bound bytes, item count, page count, depth and elapsed time. Reject duplicate names within a list, duplicate JSON keys, invalid Unicode, repeated cursors and incomplete results. Restart on a change notification during collection, with a bounded retry count.
2. Build the client projection once. The digest covers the raw upstream projection, before Splicedock namespacing; the namespaced client form derives from it deterministically. The current driver lists a single page and drops title, annotations, output schema and `_meta`, so the collector must be extended to keep them. Include all exposed fields, including descriptions, schemas, annotations, defaults, output schemas, prompt arguments and visible metadata. Omit transport envelopes and pagination cursors. Strip explicitly excluded volatile fields from both publication and hashing. A visible dynamic enum changes the digest.
3. Sort only the outer tool and prompt lists by exact name using UTF-16 code unit order. Preserve nested array order and string contents. Apply [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785), implemented in the pure core because no canonicalization library is in the repository (adding one needs separate approval), and hash the UTF-8 bytes with SHA-256. Run detection on the original content and separate normalized views. Never normalize the approved text in place.
4. Scan before publication. Treat suspicious instructions, concealed text and sensitive references as evidence with rule-specific confidence. A new digest requires review even when the scan is clean.

The [MCP tools specification](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) supports pagination and change notifications. Refresh on connect, notification and a bounded periodic schedule. Registry refresh and the `connect()` listing are one flow, so the guard hooks that flow once. A driver that mints per-caller credentials needs a call-time digest and generation check instead of a second listing hook. Notifications trigger invalidation before rediscovery. A failed refresh cannot extend the evidence deadline. A newly observed change withdraws the whole upstream. Never mix old and new pages in a published catalog.

Initially expose only `tools/list` and `tools/call` plus necessary protocol lifecycle messages. Enable prompts only when both listing and `prompts/get` are covered. Keep resources, server requests, notifications carrying untrusted content and other extensions disabled until each has an explicit handling policy.

### Make revocation effective across replicas

Publish immutable snapshots. A call retains the upstream ID, subject, generation and tool identity from its snapshot. Compare these with authoritative state at dispatch and again before releasing any result. Serialize admission changes and dispatch authorization per upstream. A cached catalog alone never grants access.

On revocation, atomically advance the generation and withdraw admission. Announce the change over Splicedock's existing `InvalidationBus` (`src/contracts/outbound/invalidation/bus.ts`, extending `InvalidationKind` with `'mcp_guard'` and `'dockwatch'` in both the contract union and the adapter's runtime `KINDS` set), invalidate caches, notify clients where supported, cancel outstanding work where possible, close transports and stop managed instances. Retry failed cleanup and alert while termination is unconfirmed. A worker unable to establish current state must deny the operation.

**Example.** A call starts on generation 12. A refresh detects a changed description and advances the generation to 13. A second call using the old name is denied. The first response arrives late and is discarded before storage or delivery. Reapproval creates a new generation. It cannot release the old response. Any external side effect already initiated may persist, so never replay the call automatically.

## 4. One call path for direct clients and Code Mode

Route every nested `tools.call` through the same admission service. Only the dispatcher can reach the driver. Apply existing profile permissions, argument rules and tool schemas before forwarding. Deny unknown tools. Keep deterministic inspection local and bounded. No external judge or reputation lookup runs on the call path.

**Outbound.** Inspect the final arguments, including nested values and keys, for credentials, policy violations and locally known malicious indicators. Use a new `SecretMatcher` outbound port (the secret broker has no inventory API) that matches within scope without exporting the credential inventory. Block matches classified as secrets or forbidden arguments. Record only rule IDs and incident references. No manifest approval authorizes an individual prohibited payload.

**Inbound.** Buffer within a policy limit and inspect text, structured content, error details and metadata before any model, nested script, log, file spill or cache receives them. Reject unsupported content and incomplete inspection. Block dangerous and suspicious results for every tier in the first release. Redact detected secrets only if the resulting object remains valid and safe across all representations. Otherwise withhold the result. Return a bounded local error with an incident reference. A blocked result may follow a successful remote write.

*Changed by [ADR 0021](0021-mask-secrets-in-results.md):* a detected secret is masked and the rest of the result is passed on. The masked result does not mark the session as sensitive.

### Sensitive data and concurrency

The MCP transport is stateless (`sessionIdGenerator: undefined`), so no MCP session identifier exists. Track a monotonic sensitivity flag keyed by the authenticated caller identity (`profile`, `agent`, `tokenId`) with a TTL. All Code Mode runs and direct calls under that key share the same state across replicas. This is deliberately conservative: one tainted client taints every concurrent session on the same token until the TTL expires. A server-issued session identifier (stateful transport or signed session token) is a possible later refinement, not part of Phase 1. A tool's source classification comes from policy, including for non-MCP results entering Code Mode. Existing non-MCP drivers retain their own execution policies.

- Before starting a declared sensitive read, atomically mark the session sensitive. If inspection detects unexpected secrets, mark it before releasing any result, including a redacted one. A failed read does not clear the flag.
- Serialize the sensitive transition with authorization of calls to untrusted destinations. After the transition, deny those calls even when the destination name is computed at runtime. A call authorized earlier can complete subject to the normal result gate.
- Preflight may reject a script that clearly combines a sensitive read with an untrusted destination. Runtime checks remain mandatory for conditional, concurrent and nested calls. Missing flag state denies untrusted dispatch. Callers without a `tokenId`, or unauthenticated callers, are denied untrusted destinations by default. Retain the flag until the TTL expires, including across reconnects.
- Start with strict denial. Defer one-shot exceptions until they can bind caller identity, destination, exact arguments, generation and expiry with atomic single use.

This flag covers observed flows within a session. It cannot track text copied into a new session or arbitrary external tools. A client carrying context across sessions needs a shared context identity before claiming broader coverage.

## 5. Managed execution

### Audit what will run

The first adapter accepts an OCI image by immutable digest. Resolve the platform-specific image and record its digest, configuration, layers, component inventory and launch policy. Inspect the final filesystem and startup configuration under explicit extraction limits. Verify the selected digest again at launch. Never fetch dependencies during startup.

For future npm, PyPI and Git inputs, resolve the full platform-specific dependency closure in an isolated builder. Require locked versions and integrity evidence. Inspect every shipped component against required advisories and apply code rules to the entrypoint, install hooks and executable dependencies within budget. Disable install hooks by default. If a build is required, audit and pin its final output. Missing components, unsupported required analysis or exceeded budgets yield incomplete coverage. A top-level package hash alone cannot authorize execution.

Use a separate, restricted discovery instance after artifact and runtime approval. This preliminary grant binds the execution digest and discovery policy, expires after one discovery attempt and grants no serving rights. It receives no production credentials or public traffic. Publish only after manifest approval and a matching pre-publication check on the serving instance under its approved policy. If discovery requires broader access, hold onboarding until an explicit discovery policy exists.

### Choose a runtime by enforceable capabilities

| Environment | Proposed adapter | Admission requirement |
|---|---|---|
| Workstation | Rootless OCI first, optional `bubblewrap` later | Confirm filesystem, process, resource and network controls before launch |
| Containerized gateway | Separate constrained runner | Accept only a typed launch spec, keep the host runtime socket outside the gateway |
| Kubernetes | Dedicated controller in a separate release | Restrict workload creation to fixed templates in a dedicated namespace |

Require a non-root identity, read-only root, isolated scratch storage, no inherited credentials or host mounts, dropped capabilities, no privilege escalation and enforced resource limits. Start with stdio and no external network. Missing capabilities stop startup. No automatic adapter fallback.

For Kubernetes, preinstall namespace policies independently. Require restricted Pod Security admission, enforced network isolation, a dedicated workload identity without an automatically mounted API token and admission checks on the controller's templates. The gateway receives no Pod or NetworkPolicy write privileges. The controller accepts references to approved subjects only. See [Kubernetes RBAC guidance on workload creation](https://kubernetes.io/docs/concepts/security/rbac-good-practices/#workload-creation).

### Network access is a separate grant

Keep `egress: none` as the default. Where a server needs access to a shared public API, prefer a broker restricted to specific operations and resources. A CONNECT tunnel grants a destination and port. It cannot enforce repository, account, path or request content inside TLS. Traffic quotas can limit volume. They cannot establish confidentiality.

A later proxy release may allow exact hosts and ports with per-instance identity, local indicator checks and enforced isolation from direct outbound routes. Resolve and validate destinations at the proxy and connect only to an approved address. Deny private, local, reserved and metadata destinations. No TLS interception. Require renewed admission for any expanded grant.

Deny every observed policy violation. For `untrusted` instances, revoke on the first unauthorized network attempt. For other tiers, apply a documented count and time window for ordinary denials. Confirmed isolation failures revoke all tiers immediately. Distinguish resource exhaustion from a confirmed compromise. Report which events a backend can actually observe.

## 6. Dockwatch, storage and recovery

### Module boundary

Run **Dockwatch** (`src/services/dockwatch/`) inside the Splicedock deployment. Dockwatch owns its SQL tables, migrations, OSINT provider adapters, scheduled feed jobs, snapshot publication and retention. Start and stop workers with the application. MCP Guard (`src/services/mcp-guard/`) owns subject bindings, assessments, consent and revocation. It consumes evidence from Dockwatch through an in-process read port and a durable change stream. Neither module directly queries the other's tables.

Use the existing database engine (SQLite or PostgreSQL). There are no numbered migrations: add SQLite DDL as a per-feature schema file registered in the schema index, add the same tables to the monolithic PostgreSQL schema, and extend the repositories in the shared store. The SQLite-to-PostgreSQL copy is dynamic, so every SQLite table must exist in PostgreSQL. No separate API or queue service is required. A future remote adapter must preserve revision checks and replay of missed changes before it can replace the in-process implementation.

### Hybrid collection and persistence

Mirror selected public indicator feeds and package advisory datasets for supported ecosystems. Fetch registry and reputation metadata only for relevant public packages during onboarding or background refresh. Cache by provider, ecosystem, canonical identifier, version and query policy, with per-entry expiry. A cache miss during a call never triggers an external request.

| Owner | Records | Purpose |
|---|---|---|
| Dockwatch | `dockwatch_feed_runs`, `dockwatch_snapshots` | Track source revisions, content digests, coverage, expiry and publication state |
| Dockwatch | `dockwatch_indicators`, `dockwatch_assertions` | Separate canonical identifiers from versioned provider claims, affected ranges, provenance and withdrawals |
| Dockwatch | `dockwatch_metadata_cache`, `dockwatch_changes` | Store scoped enrichment and replayable change sets keyed by revision |
| MCP Guard | `mcp_subject_indicators`, `mcp_assessments` | Index dependencies even before any adverse match. Pin evidence references, policy and snapshot revision for each decision |

Keep referenced evidence while its decision is retained. Optional object storage may archive raw public feeds. Rebuild the per-replica RAM index from SQL on restart. Never persist MCP payloads in Dockwatch storage.

### Publication and reads

1. A worker acquires a per-source lease, stages the import, validates scope and completeness, and normalizes provider claims. Reject a stale lease or older revision at commit. A failed import leaves the last published revision and its original expiry intact.
2. Publish the snapshot pointer and durable change set in one SQL transaction. Include withdrawals and changes to cached evidence used for decisions. Preserve independent claims from other providers.
3. MCP Guard replays changes in order. In one transaction, invalidate affected admissions and advance its processed revision. If impact is unknown, suspend the dependent set. Reassess suspended subjects before restoring access. Processing the same revision twice must be safe.
4. At dispatch and result release, compare the authoritative published revision, Guard's processed revision and the immutable local index revision for required sources. Require equality, fresh evidence and a valid admission in the same authorization check. On mismatch, hold the affected operation and request local catch-up. Never treat a stale index as a negative match.
5. `InvalidationBus` (`onMessage` / `onResync` on `dockwatch` and `mcp_guard` kinds) accelerates refresh across replicas. On restart or missed notification (`onResync`), read the durable checkpoint and replay pending changes. If history has expired, rebuild the index and reassess the dependent set before resuming.

### Evidence policy

Start with one package advisory provider and one local indicator feed. Add reputation providers only when their evidence changes a defined decision. External queries require an explicitly public identifier and approved provider. Never send arguments, result bodies, internal names, private packages or trusted upstream identifiers.

- **Confirmed** means an active record from a designated authoritative source that matches the exact affected artifact or indicator at the source's stated scope. A shared IP, domain age, absent signature or generic vulnerability report alone cannot establish malicious intent. A URL in returned text implicates that result first.
- **Freshness** is configured per required source. Proposed starting values are a six-hour refresh and a 24-hour maximum snapshot age, capped by any earlier provider expiry. Retry with backoff while the last valid snapshot remains current. On expiry, suspend affected admissions and stop affected managed instances. Optional enrichment failures generate diagnostics only.
- **Reassessment** runs on feed publication, policy change and scheduled refresh. Index affected subjects. Invalidate affected admissions before permitting calls under the new evidence revision. If impact is unknown, suspend the dependent set until reassessed.
- **False positives** go through evidence correction. Preserve the disputed finding, obtain a corrected or withdrawn record, rescan, then require explicit reactivation after quarantine. No click-through or YAML override for a confirmed critical finding. A provider outage cannot clear an existing block.

### Assessment pipeline

Dockwatch supplies normalized claims and provenance. MCP Guard applies a versioned policy to a single subject and evidence revision. Run the following stages during onboarding and reassessment. Keep external inference off the call path.

1. **Apply deterministic rules first.** A confirmed critical finding immediately sets `dangerous`. Skip scoring and inference. Missing required evidence holds admission under Section 2. A deterministic review finding sets a floor of `suspicious` regardless of the score.
2. **Correlate claims.** Group aliases and syndicated copies by original advisory, affected object and scope. Preserve all provider references. Count each underlying event once, using its strongest applicable weight. If independence is uncertain, do not award extra points. Recompute from active claims after a withdrawal.
3. **Score weaker signals.** Assign each independent event to one risk category. Sum nonnegative policy weights within each category up to its cap, then sum the capped totals. At or above the review threshold, emit a `risk-review` finding with contributing evidence IDs. Below it, retain signals as observations. Scores alone can trigger review but can never establish `dangerous`, cancel a finding or grant access.
4. **Optionally escalate with AI.** The semantic judge may add a `semantic-review` finding, raising `clean` to `suspicious`. It cannot set `dangerous`, change weights, remove findings or approve a subject. Supply only bounded, policy-approved evidence. Treat source text as untrusted data. Accept only a validated decision with references to supplied evidence. Give the judge no tools or secrets.
5. **Record and decide.** Persist the evidence revision, correlation groups, contributions, caps, threshold, policy digest, judge status and resulting findings in the assessment. Apply Section 2 to determine admission. Show the operator which observations contributed and which copies were merged.

Include weights, caps, threshold, correlation rules and judge configuration in the effective policy digest. Cache judge output by subject, input digest, model revision and prompt policy. Record optional failures as unavailable and retain the deterministic result. If policy requires a judge, a missing or invalid response means incomplete coverage. An outage cannot clear an existing review finding.

**Calibration example.** With a test threshold of 5, two feeds repeating the same 3-point event contribute 3. An independent 2-point event in another category brings the total to 5 and triggers review. These are fixture values only. Calibrate production weights and thresholds against reviewed examples before enabling score-based enforcement. Keep deterministic rules active throughout calibration.

### Pure evaluation core and extension points

Use a functional core with an imperative shell. The shell reads versioned evidence, samples the evaluation time once, obtains any judge response and commits the decision. The core receives immutable values and returns a decision trace. It has no database, network, clock, randomness, environment, logging or model client. Replaying a captured input with the same plan must reproduce the same canonical output.

| Pure function | Responsibility |
|---|---|
| `compilePlan(policy, registry)` | Validate stable IDs, versions, input schemas, phase, scope and required coverage. Reject duplicates, unknown references and invalid configuration before activation. Sort by phase and stable ID. |
| `evaluateChecks(plan, facts)` | Give each check an independent projection of the same facts. Collect typed signals and coverage. Checks cannot see sibling outputs. |
| `summarize(signals, policy)` | Correlate, deduplicate and score once. Preserve original evidence references. |
| `planJudge(summary, policy)` | Return either a bounded evidence request or a reason to skip. The shell performs any inference and supplies the recorded response as data. |
| `evaluateGates(plan, context)` | Evaluate each gate against the same immutable summary, coverage and validated judge finding. Return constraints without side effects. |
| `reduceDecision(constraints, review, policy)` | Apply Section 2, emit the trace and proposed actions. The shell rechecks generation and evidence revision before committing. |

Built-in critical rules and required coverage checks run before optional work. Stop early only for an irrevocable denial, recording skipped stages. Run the core again with fresh inputs if state changed during inference. Never replay a remote MCP call as part of assessment.

**A check reports evidence. A gate constrains a decision.** Only the trusted reducer can apply a matching human review. Merge constraints by set union with stable keys and canonical ordering. Denial takes precedence over incomplete coverage, then review, then eligibility. An empty result adds no constraint. It cannot remove a previous one. Mandatory rules cannot be replaced or disabled by extensions.

### User-authored rules

Propose a restricted expression format for operator-authored rules. Keep built-in checks and gates as reviewed, pure TypeScript functions. Both use the same registry. Adding a rule over existing facts requires a descriptor, an expression and fixtures. A new external data source requires a separate collector and a versioned fact schema.

Because `docs/architecture.md` allows `acorn` (JavaScript AST, without TypeScript type annotations) in service cores, either:
- author expressions in a **restricted JavaScript expression subset** whose input/output types are declared in the rule descriptor (Zod/JSON schema) — requiring zero new core packages and zero `.dependency-cruiser.cjs` changes, **or**
- accept TypeScript-annotated expressions parsed in a dedicated adapter into the same pure, typed expression tree before passing it to the core interpreter.

The grammar is a bare arrow-function expression parsed by `acorn` inside the core. A check and a gate are separate descriptors; the examples below show the check body first, then the gate body. Illustrative contract for one metadata projection (typed by the descriptor):

```ts
// Descriptor projection:
//   Facts   = Readonly<{ provenance: "verified" | "absent" | "unknown"; provenanceRef: string }>
//   Signal  = Readonly<{ kind: "unsigned"; evidenceRef: string }>
//   Summary = Readonly<{ counts: Readonly<{ unsigned: number }> }>
//   Constraint = Readonly<{ action: "review"; reason: "verify-origin" }>

(f) =>
  f.provenance === "absent"
    ? { kind: "unsigned", evidenceRef: f.provenanceRef }
    : null

(s) =>
  s.counts.unsigned > 0 ? { action: "review", reason: "verify-origin" } : null
```

The compiler derives the summary projection from declared signal kinds. The reducer counts distinct evidence groups per kind, defaulting to zero for a completed check with no match. Missing coverage remains explicit. Unknown provenance is a coverage question handled by policy. The gate can request review independently of score. User rules never supply weights, authority levels or a final verdict.

**Execution model.** Parse the expression at registration and compile only allowlisted syntax into a small, typed expression tree. Evaluate that tree with a bounded interpreter. Do not execute uploaded JavaScript or transpiled TypeScript. Support literal values, schema-declared field reads, comparisons, boolean operators, conditionals and fixed-shape result objects. Reject all other constructs, including imports, calls, loops, mutation and dynamic property access. Bound source size, tree depth, evaluation steps and output size. Never expose raw MCP payloads, secrets, host objects or callable values to snippets.

**Registration and lifecycle.** A descriptor declares a stable ID, optional profile scope (or global default), immutable revision, check or gate kind, input projection, permitted output codes and fixtures. Validate evidence references against the supplied projection. Require operator approval of the source digest and dry-run diff before activation. Include the compiled plan, interpreter version and rule revisions in the policy digest. Roll back by activating a previous approved plan through a new policy generation. An invalid candidate leaves the active plan untouched.

**Failure semantics.** Missing inputs, unsupported schemas, budget exhaustion and invalid output produce explicit coverage failures. Required failures hold admission. Optional failures remain visible and cannot clear previous findings. Run candidate rules in observation mode until promoted. Initially permit user snippets only during onboarding and reassessment. Keep dispatch and result inspection on the built-in deterministic path.

## 7. Rule editor and historical simulation

Use the existing Splicedock Admin theme, typography and components for the editor and reports. The Admin UI opens a draft from an immutable rule revision (scoped to the gateway policy or a target profile). The header identifies the base plan, candidate revision and last tested digest. Keep draft editing, simulation and activation as distinct permissions. Saving a draft never changes the active plan.

1. **Edit.** Offer check and gate templates, completion from the declared projection, allowed result codes, inline diagnostics and a source diff. The server validates the same restricted syntax and schemas used at activation. The browser never executes author text.
2. **Test.** Run fixtures through the production evaluator. Show the projected input, expected and actual output, evidence references, coverage and first differing stage. Include a match, a non-match and missing evidence for each rule. A gate test also verifies that a mandatory denial survives.
3. **Compare.** Freeze a cohort by profile scope, UTC interval, upstream and assessment IDs. Default to the latest assessment per subject in the interval. Offer all assessments as a separate unit of analysis. Show both assessment and distinct upstream counts. Compare the active plan with the draft on identical inputs.
4. **Inspect.** Filter transitions by changed verdict, changed findings, unchanged or non-comparable. A row opens the recorded decision, baseline and candidate traces side by side. Link each changed constraint to a rule revision and show the first divergent stage. Count newly required approvals separately from risk changes.
5. **Observe and promote.** Run the candidate alongside the active policy without authority over live decisions. Bind approval to the candidate digest, baseline generation, fixture report, comparison report and observation results. Show excluded cases and require acknowledgement of coverage gaps. A cancelled or failed comparison cannot qualify. If no comparable history exists, record that outcome and require a successful observation pilot and fixture report instead. Reject stale approvals after a competing edit or plan change. Activation starts a new generation and live reassessment under current evidence.

The editor follows `Draft → Test → Simulate → Observe → Enforce`. Editing the source, projection or configuration invalidates the candidate's prior reports. Keep the last active plan in force throughout. A disabled custom rule remains available in revision history. Disabling an enforced rule is itself a policy change subject to review.

### Replay contract

Capture a minimal, versioned projection at assessment time, including facts for negative matches, explicit missing fields, observation time, expiry, policy and evaluator versions, evidence references, review state and permitted judge receipts. Store only approved fields in SQL storage with retention and admin access controls. A digest or list of findings alone cannot reconstruct a negative match. Retain the compatible evaluator, schemas and plan while exact replay is supported.

| Mode | Question | Inputs |
|---|---|---|
| Verify original | Can we reproduce the recorded result? | Original plan, evaluator, evidence, decision time and review state. Report any mismatch separately. |
| Compare policies | What would the draft change? | Baseline and candidate evaluated at the same historical instant on the same captured evidence. Compare risk before human approval. Calculate approval validity separately for each plan. |

Simulation is read-only with respect to live state. No external queries, model calls, notifications, approvals, revocations or tool dispatch. Reuse recorded judge output only for matching input, subject and judge policy. If required facts or a necessary receipt are missing, mark that comparison unavailable with a reason. Do not silently substitute current facts, zeroes or a clean verdict. If both plans reach an unconditional denial before missing inputs matter, the outcome remains comparable.

**Accounting.** Partition selected rows into comparable and non-comparable. Compute change rates over comparable rows only. For example, 3 changed decisions out of 8 comparable cases from 10 selected means 37.5% changed with 80% coverage. Display the two exclusions beside the rate. An increase in reviews alone says nothing about accuracy without independently labeled outcomes.

**Storage and execution.** Keep immutable rule revisions and fixture reports in the policy module. Reference assessment projections by ID. Store a frozen run manifest, per-row trace deltas and a completion marker separately from live decisions. Process bounded batches with idempotent row keys, progress, cancellation and resume. Enforce admin/profile access checks on selection, row inspection and export. Expired inputs remain explicit gaps. Do not extend raw data retention by copying payloads into reports.

## 8. Delivery and acceptance

Keep policy evaluation pure in `src/services/mcp-guard/` and external evidence collection isolated in `src/services/dockwatch/`. Put persistence, transport, assessment providers and runtime controls behind outbound ports (`src/contracts/outbound/`). Wire adapters at the composition root (`src/main.ts`, `create-mcp.ts`, `create-cache-sync.ts` and `builtin-backends.ts`). Keep the existing approval service responsible for consent and the admission service responsible for authorization.

### Phase 1 — Remote MCP protection and Dockwatch

Phase 1 ships dark: every new component is off by default and changes no behavior while guard mode is off. Only the per-upstream activation gate changes behavior. Ship one release with a single activation gate per upstream. The following checks are cumulative. Implementation can land incrementally behind a disabled route.

| Area | Acceptance criteria |
|---|---|
| Identity and durable reviews | SQLite and Postgres agree on stale approvals, concurrent revocation, expired evidence and restart recovery. |
| Discovery and calls | Reordered pages preserve the digest. A changed enum withdraws every tool. Stale calls fail across two replicas, blocked results never spill and concurrent Code Mode calls respect sensitivity. |
| Local Dockwatch and reassessment | Verify initial sync, feed loss before and after expiry, a withdrawn advisory and an internal identifier that never leaves the gateway. Record unknown remote package identity as a coverage gap. |
| Snapshot consistency | Pause one replica during publication. It must withhold calls and late results until catch-up. Replay a duplicate change, restart with an empty RAM index and verify that cache misses cause no external requests during calls. |
| Assessment pipeline | Verify duplicate reports, category caps, scores just below and exactly at threshold, partial withdrawals and critical-rule precedence. Test disabled, unavailable and malformed judge responses. Confirm that inference can only add review findings. |
| Pure core and registry | Replay frozen fixtures, permute registration order and duplicate identical constraints. Require identical canonical output. Add a check and a gate without editing the evaluator. Verify that adding a review constraint cannot weaken a denial. |
| End-to-end revocation | Admit a reviewed proxy, start a call, then publish a confirmed critical indicator for that upstream. Both replicas must withdraw its tools, deny direct and nested calls, and discard the late result. A corrected feed alone cannot reactivate it. |

**Activation gate.** Enable a reviewed proxy only after all checks pass and its required local Dockwatch snapshots are current. Require an indicator snapshot for every proxy and package evidence when package identity is known. Missing initial evidence keeps the route disabled. Apply Section 6 to subsequent refresh failures.

**Optional snippet authoring.** Ship the registry with Phase 1. Enable user authoring separately after tests cover syntax rejection, bounded evaluation, profile scoping, invalid evidence references, approval invalidation and rollback. Verify the example with verified, absent and unknown provenance.

**Editor and simulation acceptance.** Start capturing approved replay projections in Phase 1. Before enabling the editor, verify reproducible traces, a new field absent from older history, a mismatched judge receipt, policy-only approval invalidation, zero comparable rows, cancellation, stale drafts and access isolation. Assert that simulation produces no live effects.

### Phase 2 — Offline managed OCI execution

Add pinned OCI audit and an isolated offline runner after Phase 1 passes. Reject a changed image, incomplete inventory, missing isolation and a mismatched serving manifest. Verify shutdown and recovery after runner failure.

### Phase 3 — Additional capabilities

Deliver brokered network access, package builders and additional runtimes independently. Each adapter must pass the same admission, isolation, revocation and cleanup contract before opt-in.

**Rollback.** Disable affected routes and stop affected instances. Never revert to unguarded forwarding.

**Operational signals.** Track decisions by bounded reason code and layer, age of required Dockwatch evidence, pending review duration, revocation-to-withdrawal latency, outstanding cleanup and call-path overhead. Keep raw payloads and high-cardinality identities out of metrics. Measure latency and review volume on a representative pilot before wider rollout.

## 9. Parameters to verify before implementation

- **Repository fit.** Map proposed ports and table names to the current architecture, ADR 0013, migration tooling (`services/database/adapters/`), `InvalidationBus`, approval service, Code Mode dispatcher and Admin UI components. Confirm which existing abstractions can be reused and decide between restricted JS expressions (using existing `acorn` in core) vs adapter-side TS parsing for user-authored rules.
- **Provider selection.** abuse.ch feeds require an Auth-Key (sent as an `Auth-Key` header by the shipped URLhaus provider, never in the URL), so keep it in the secret broker or an env var and store only templated URLs. Its community tier is non-commercial and it has no revocation endpoint, so use snapshot replacement with quota-bound cadence. OSV malicious-package records come from per-ecosystem `all.zip` exports and carry `withdrawn`. The first network feed is OSV; URLhaus is optional. Evaluate OSV and OpenSSF Malicious Packages for supply-chain coverage and URLhaus or ThreatFox for network indicators. Verify overlap, access terms, update cadence, withdrawal semantics and maximum useful age per source. Registry metadata, Scorecard and provenance checks are optional enrichment candidates.
- **Operational limits.** Measure feed volume, index memory per replica, refresh lag and call-path cost. Set retention windows, replay batch limits and interpreter budgets from pilot measurements. Keep historical exclusions visible after data expires.
- **Policy calibration.** Select weights, category caps and review thresholds using reviewed examples. Decide where optional inference is permitted and which evidence projections may be retained. The numerical examples in this ADR are illustrative.

### Phase 1 implementation status (2026-12-14)

- **Activation gate.** `buildDefaultPlan({ requireIndicatorSnapshot: true })` adds a required `indicator-snapshot` check; the admission service takes an `extraFacts` supplier (`indicatorSnapshotFacts`) and holds the route (`required-coverage:indicator-snapshot`) until every required Dockwatch source has a snapshot within its maximum age. A missing source, stale snapshot or repository error is "not current". The composition root does not enable it yet: no Dockwatch feed is configured, so the option stays off and Phase 1 remains dark.
- **Minted-credential drivers.** Per-caller drivers admit under the shared `mcp_proxy:<namespace>` subject key; the call-time `isAdmitted` check on that key covers them. A separate per-caller digest and generation is not implemented.
- **Not measured.** Feed volume, index memory, refresh lag and call-path cost in this section have no pilot numbers: no real feed or load run has been done, and none are claimed. 
- **Measured (2026-12-14).** `tests/unit/mcp-guard` ran against a real Postgres 16 (re-run 2026-12-14 after the consent-flow change: 23 files, 180 tests passed, none skipped; the Postgres suites now call `ensureSchema()` first). v8 coverage over the guard, Dockwatch and store code: guard core about 96% statements / 88.5% branches; stores 94-98%; Dockwatch scheduler and OSV provider about 93% (functional feed test). Re-measured with `tests/unit/mcp-guard` plus the functional feed test over `src/services/dockwatch/**`: 94.93% statements / 83.83% branches / 92.85% functions / 96.77% lines; `replay.ts` is covered by `tests/unit/mcp-guard/replay.test.ts`. These are test-coverage numbers, not pilot or load numbers.

## Shipped OSINT feed providers (2026-12-14)

Configured under `mcp_guard.feeds` (each entry also adds its source to the indicator sources; `feed_refresh_ms`, default 1 h). A snapshot publish triggers a re-probe, and the required `indicator-match` check denies (`critical`) a subject whose host or package is listed. Missing or incomplete matching fails closed.

| Provider | Source id | Kind | Notes |
|---|---|---|---|
| OSV | `osv:<eco>` | package | Malicious-package (`MAL-`) records. |
| threat.cafe | `threatcafe` | package | Only `known_bad` verdicts. The Ed25519 signature is verified over the **raw bytes** before parsing, against a **pinned** public key and `key_id` (`public_key_pem`, `key_id`); an expired or unsigned feed is rejected. License CC-BY-4.0: attribute threat.cafe. |
| CERT.pl | `certpl:domains` | host | Keyless phishing/malware domain list; entries with a `DeleteDate` are dropped. |
| URLhaus (abuse.ch) | `urlhaus:hosts` | host | Needs a free abuse.ch Auth-Key (legacy exports return 410 since 2026-10-21). The key is resolved at every fetch: the env var named by `auth_key_env` wins when set, otherwise the value an operator saved in the admin UI (Config → API keys, write-only, AES-256-GCM at rest under a key derived from the admin token, so rotating the admin token makes it unreadable and it must be re-entered), otherwise none. It is sent as a header and never stored in config, logs, API responses or HTML. **Unverified against the live API** (no key was available); the endpoint path is an assumption. The key is only ever sent over https (the schema rejects a non-https `base_url`, the provider refuses before any request) and redirects are never followed. The key actually used (env or saved) is validated before any request is built: shorter than 4 or longer than 256 characters, or characters that are not header-safe printable ASCII, count as no key (the feed idles with the fixed `no-auth-key` message; an invalid env value does not fall back to the saved one) and the value is never echoed. Errors are masked with the key the request actually used, and upstream response problems use fixed messages. Saving or deleting the key runs the feed at once (a change during a fetch queues one re-run). Every fetch has a deadline (`FETCH_TIMEOUT_MS`, 120 s) and an abort signal, so a hung body cannot block the queued re-run with a new key; stopping the loop aborts in-flight fetches. A run that starts with an aborted signal never calls the provider, and a result is discarded (the run fails with the fixed aborted/timed-out message) if the signal fired or the deadline passed by the time the provider resolved or just before publishing, so a provider that starves the timer cannot publish late. Only one entry per provider type is allowed in `mcp_guard.feeds` (entries of one type share a source, timer and kick slot). With no key the feed idles with a warning and retries every minute at most; it is **not** required when it is only implied by the feed list, but it **stays required** when `urlhaus:hosts` is listed explicitly in `indicator_sources` (fail closed, also when the key is deleted, the admin token is rotated or the settings read fails). The key can be set or replaced live with no restart. |

**Operational hazard.** A configured feed's source joins the *required* indicator sources. A feed that never publishes (for example URLhaus with a wrong key or the unverified endpoint) or stays down longer than `indicator_max_age_ms` holds every remote `mcp_proxy` (fail closed). URLhaus has three cases. With no key (env unset, nothing saved in the UI) the feed idles and is not required, unless `urlhaus:hosts` is listed explicitly in `indicator_sources`, which keeps it required regardless of the key (fail closed). With any saved key, right or wrong, it becomes required at once: from the moment the key is saved until the first successful fetch the proxies are held (saving or clearing the key runs the feed immediately and re-checks admissions, so a corrected key does not wait for the next interval). A mistyped or revoked key therefore holds every remote `mcp_proxy` until it is replaced or cleared (Config → API keys → Clear); the same applies to a bad key in the env var. Enable a feed only after it has published once; verify the URLhaus key and endpoint against the live API before enabling enforcement.

A smoke test (`tests/functional/osint-smoke.test.ts`) connects a real `McpProxyDriver` to a stub MCP server (127.0.0.1) through the real admission gate, with a CERT.pl-shaped feed served over local HTTP and ingested by the real provider and scheduler: when the feed lists the stub's host its tools are hidden and the decision is `critical`; with an unlisted feed it is not denied as critical and has no coverage hold; with no snapshot it fails closed. It does not exercise the live feeds (threat.cafe and CERT.pl were separately parsed from real downloads on 2026-12-14).

## Phase 1 cross-vendor review (Codex, read-only, 2026-12-14)

An independent review of `main...HEAD` found no gap in anonymous-caller denial or core isolation. Fixed in this branch: guard-off discovery (single `listTools`), guard-off exposure of review routes and replay capture, and Dockwatch delta merge clearing indicators still asserted by another advisory (over-retains until the next full refresh, because assertions carry no version).

Also fixed after the review: an allowed call carries the generation it was admitted under and result release re-checks that generation (#1, dispatch itself still reads the current admission once); the production subject digest now binds endpoint and authorization scope, never credential values (#3); an admitted subject is re-confirmed against the live generation so a concurrent revocation is not reported as admitted (#4, the second-admission-ID concern is not addressed); inbound results count `structuredContent` toward the byte budget and outbound arguments beyond the depth/string limits are denied as `outbound-uninspectable` (#5); results are also scanned for secrets (including `structuredContent`) and blocked as `result-secret`, failing closed when the scan cannot complete; review decisions are conditional on the current subject digest in a single statement (#6, partly); reviews now store their canonical findings (`mcp_reviews.findings_json`, additive column) and the pending list returns them; opening a review supersedes any other pending review for the subject, so a findings-only change makes the old review undecidable (decide returns 409) and findings that flip back revive theirs (#6 completed, #7 findings omission).

Still open, not fixed in Phase 1 (Phase 1 ships dark, so none is reachable with `mcp_guard.enabled=false`); each must be closed before the guard is enabled:

1. Dockwatch freshness (`mcp_guard.indicator_sources` / `indicator_max_age_ms`, opt-in; empty sources leave the gate off) is checked at admission, at dispatch (`evidence-stale` denial) and at result release; a failing check fails closed. Each admission also records the snapshot revision of every required source (`mcp_generations.admitted_evidence`, e.g. `a@7,b@2`). A call or release whose current revision differs, or whose admission recorded none, waits (bounded, 10 s, one in flight per subject and replica) for that upstream to be re-assessed, which re-binds the token by compare-and-set; admission and revision are then read again for the generation held before the wait (a successor generation is denied), and if it is still behind it is denied as `evidence-stale`. Overlapping assessments of one subject are ordered by a per-subject sequence taken when the assessment STARTS (`mcp_generations.assess_seq`, handed out by `advanceGeneration` in the same statement that returns the row). Admit, evidence refresh and revoke are each one UPDATE that applies only while the digest is unchanged and no newer-started assessment has applied (`applied_seq <= seq`), and they record `applied_seq = seq` in that same UPDATE. The assessment that started last therefore wins in either finish order: a hold is never lost to an older allow (even one that bound a newer revision), an older hold never clears a newer allow (even when every compare field is unchanged), and a newer hold still revokes after an older allow. A deny/hold is applied even when nothing is admitted yet, so an older allow that is still running cannot admit past it. A revoke bumps the generation only when it clears an admission, so a newer allow can re-admit after an older hold revoked first. An admit additionally needs `assess_seq = seq`, i.e. it applies only while it is still the latest-STARTED assessment of that digest: a stale allow that finishes after a newer one started simply does not admit and the newer assessment decides, which also closes the A -> B -> A case where the digest is back to the stale allow's value but a newer assessment is in flight (evidence refresh cannot admit, so it stays gated by `applied_seq` only). A lost allow does not revoke, so it cannot clear an admission that is still valid. It reports what the row says: admitted if the same digest is still admitted (so a replica that lost the race keeps the tools listed). A digest that is not admitted yet, such as right after its approval, waits up to 19 seconds for the verdict of the newer assessment and reports that one. For a hold or deny the revoke is recorded FIRST and the review opened afterwards (`openReviewIfLatest`, every statement gated on the sequence still being the latest-started one), so a stale hold never supersedes the winning hold's pending review, and a review store failure still leaves the subject held and propagates afterwards. The call guard decides from ONE read of the generation row (generation, digest and `admitted_generation` together), so a revoke plus re-admit between two reads cannot make an old generation pass. Both columns are `NOT NULL DEFAULT 0`, added in place on SQLite and Postgres. A denial also nudges a debounced (60 s) full re-probe so the re-assessment happens without waiting for the next refresh cycle. Admissions made before this column existed carry no token and are re-assessed once the gate is on.

   **Rollout constraint (mixed versions).** The sequence columns and the sequence-gated UPDATEs only protect writes made by replicas that know about them. Replicas running the previous release ignore `assess_seq`/`applied_seq` and write admissions, revocations and reviews unconditionally. Rolling deploys with old and new replicas sharing one Postgres must therefore be avoided for this migration: deploy it as a single replica or with a recreate strategy (stop every old replica, then start the new ones). This is a deployment requirement, not something the code enforces. Feeds that populate the snapshots are described in the next section.
2. Review routes no longer bypass the consent flow: a decision request opens a `mcp_review` system approval (HTTP 202) and only an approved approval applies the decision through `ReviewService.decide`, which re-checks the subject, findings and generation digests (stale decisions are rejected). Remaining caveat: the admin layer has no permission model, so any authenticated admin can open a request; approval itself is the gate.

## Addendum: skill scanning and MCP review proposals (2026-12-15)

Dockwatch is also the place where skill-scan procedures are configured. The policy (built-in rule overrides, custom regex and LLM-judge rules, judge settings, exemptions) is stored as JSON under the runtime setting `skills.scan.policy`; the judge API key is a separate write-only encrypted secret (`secret.skills.judge`). The judge stays escalate-only as in ADR 0013, each LLM rule carries its own criterion prompt, and only operator-origin skills can be exempt. Upload, learn and registry refresh share one `effectiveRules(policy)`; a failing policy store falls back to the shipped rules plus the last good custom rules (exemptions, judge settings and built-in overrides are dropped for the outage), never to no rules.

Decisions: (1) policy edits are audited by a log line and "last changed by/at" in the panel, not by a new event-log source, because the event log is derived from existing tables; (2) the core package allowlist gained `node:vm` for the regex match budget; (3) pending MCP reviews are proposed in Approvals by a 60 s sweep (cap 25 per sweep). An auto-opened approval has a 3-part argv (`subject`, `subject digest`, `findings digest`): approve approves the review, reject rejects it, and `ReviewService.decide` still re-checks the digests. The explicit Dockwatch request keeps a 4-part argv with the status baked in and only an approved approval applies. A large backlog of first-seen servers can therefore produce up to 25 push notifications at the first sweep; the sweep window rotates, so a backlog beyond 25 is proposed over successive sweeps, and a decision on a proposal past its `expires_at` is ignored.

Limits to know: (a) custom regexes run per line in 2048-character overlapping windows (with the static check and the 50 ms probe budget), so a match longer than about 256 characters that straddles a window boundary can be missed (an evasion by padding), and `^`/`$` also match at window edges inside a very long line; (b) the registry rescan only rewrites a stored verdict when it gets worse (ADR 0013), so disabling or downgrading a rule does not release skills already held, and those are released by a review decision. The same holds for the outage fallback: one failed policy read during a refresh scans exempted skills with the shipped rules, and a worse verdict stored then stays until a human review clears it; (c) the judge base URL must be https (or http on localhost) with no credentials, query or fragment, and judge reasons are scrubbed of the API key before they are stored; (d) a sibling replica drops its cached policy before it rescans on a `skills` invalidation.

## Addendum: MCP policy & judges (2026-12-15)

Dockwatch stores version 1 MCP manifest policy under `mcp.guard.policy` and Code Mode judge policy
under `code-mode.judge.policy`. The MCP policy is resolved for each admission and cached for five
seconds. An unreadable or invalid MCP policy uses the shipped plan plus custom rules from the
replica's last valid read. The empty document uses the shipped plan. The normal indicator
configuration determines which indicator checks are required. The policy cannot remove those
checks, grant critical severity, or change the MCP Guard feature switch.

MCP manifest rules support review or weighted signals. Up to 32 custom patterns may be saved, each
up to 500 characters. They run in overlapping 2048-character windows with a 50 ms budget per rule
across the manifest. A timeout fails required coverage. Anchors apply to individual windows and
matches longer than the 1024-character overlap can straddle windows. Weights range from 0 to 100,
category caps from 0 to 1000, and the review threshold from 1 to 1000. Built-in check and pattern
identities are stable. The expression engine remains outside the policy API.

The optional manifest judge can flag only an existing tool against an enabled criterion. Its
scaffold and JSON contract are fixed. It adds review signals keyed by tool and criterion, while
free-text reasons are scrubbed of the key and capped at 200 characters. Assessment rows include
the policy revision hash and judge status. Reasons and policy metadata stay out of the findings
digest. An unavailable judge produces no signal. A required judge uses the existing hold gate.

The model receives at most 64 tools, 64 prompts, and 1,000–64,000 manifest characters per call
(16,000 by default). Each policy supports up to 16 criteria of 1,000 prompt characters each.
Requests time out within 15 seconds, with at most two concurrent requests and 30 requests per
minute per replica. Replicas share verdicts and in-flight leases for the subject, criteria and
model through `mcp_judge_cache`. Verdicts expire after an hour by default (configurable from one
minute to one day). Failed requests are cached for 15 seconds. The cache claims are independent
of admission sequence and approvals. The cache table is created on both SQLite and Postgres
at startup.

All three planes use the shared connection from the skills policy or its environment configuration
and the existing encrypted key. The Code Mode policy's optional model field is a shared model
override. Code Mode also accepts separate script and trace prompts, criteria, mode and numeric
thresholds. Omitted Code Mode fields fall back to the environment or shipped defaults. When a
stored policy cannot be applied, Code Mode checks the legacy environment configuration and blocks
if no suitable gate can run.

Policy saves publish an `mcp-guard` invalidation, which clears the runtime caches and prompts
a new upstream probe on each replica. Periodic runtime fingerprint reconciliation retries missed
notifications. Saves are audited by actor and policy name, and the settings store records the
last change time and actor.

### Audit-only admission (`mcp_guard.blocking`)

`dockwatch.blocking` only softens the indicator layer. Admission itself holds every new or changed
manifest until a human approves it, so an upstream whose manifest changes loses its tools until
someone clicks. The runtime toggle `mcp_guard.blocking` (Config → Features, default on) is the
guard-wide audit-only switch. Off, a hold or deny from the pipeline is recorded as
`audit-only:would-hold` or `audit-only:would-deny`, the upstream is admitted, a review stays open
in Approvals, the Dockwatch event log shows it as a warning, and the override is logged (subject
and reason codes only). An operator's explicit rejection is still enforced, a failing flag read
enforces, and the call guard (outbound secrets, sensitive sessions) is unchanged. Re-enabling
blocking does not re-hold subjects admitted while it was off; they stay admitted until their
manifest changes or a pending review is rejected. A decided review now triggers an immediate
re-probe, so a rejection reaches a live upstream without waiting for the next refresh.

## Consequences

The operator pays for explicit baseline reviews, occasional full-server pauses and shared authorization state on the call path. The benefit is a reproducible answer to which interface was approved, which evidence justified access and when access ended. Availability depends on the review store and required Dockwatch evidence. The first release intentionally excludes network-dependent managed servers and unguarded protocol extensions.
