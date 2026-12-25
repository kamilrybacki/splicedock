# ADR 0013: Skill scanning and human review

**Date:** 2026-12-10
**Status:** Accepted.

## Context

ADR 0012 serves skills to agents as `skill://` resources. A skill is prompt
content, so a hostile or careless skill is an injection surface: it can tell an
agent to ignore its instructions, read credentials, or pipe a download into a
shell. Skills come from the operator's own directories and, optionally, from
upstream MCP servers, so the gateway cannot assume every file is benign.

Two constraints shape the solution:

- The gateway must decide fast whether to serve a skill, without a person in the
  loop for the common case. Most content is clean and should pass untouched.
- A suspicious skill needs a human decision, and that decision must outlive the
  approval that collected it. `ApprovalService.expireAll` deletes both pending
  and approved rows on a timer, so `pending_approvals` cannot store the durable
  answer.

The scanner is a heuristic, not an antivirus: it can miss things and can flag
things that are fine. That is why the interesting part of the design is what
happens on a positive finding, not the rule set.

## Decision

1. **Verdicts.** Every served skill is scanned over the bytes of every file. The
   scanner returns one of three verdicts:
   - `clean`: no finding. Serve and cache the decision.
   - `suspicious`: at least one non-critical finding. Hold for review unless the
     operator chose to reject.
   - `dangerous`: at least one critical finding (remote-shell pipes, destructive
     disk commands). Always blocked, never reviewable through the approval flow.

   The verdict is computed from the aggregate content; findings carry a rule id,
   severity, file, line and a short excerpt for the admin UI.

2. **Aggregate digest.** A skill is identified by the `sha256` over the sorted
   `(path, digest)` pairs of all its files. The pair list is JSON-encoded before
   hashing so file boundaries and duplicate entries are unambiguous. Reviewing
   bytes therefore keys on exact content: any change to any file produces a new
   digest and a fresh review, while an unchanged skill reuses the prior one.

3. **Fail closed.** If the scanner throws, a file cannot be read, the review
   store is unavailable, or a cached row is unparseable, the skill is treated as
   suspicious at best and blocked from being served. An error is never a reason
   to serve. Read failures also override an older approval for the same digest:
   integrity that cannot be confirmed is not trusted.

4. **Durable table `skill_reviews`.** Decisions live in their own table keyed by
   `(skill_path, aggregate_digest)` with `verdict`, `findings_json`, `status`
   (`pending` | `approved` | `rejected`), an optional `approval_id`, and the
   decision metadata. It exists instead of reusing `pending_approvals` because
   approvals expire and are swept; the table is the source of truth and outlives
   every request that produced it. Both SQLite and Postgres adapters implement
   it behind `SkillReviewRepository`.

5. **Approvals are only the request/decision channel.** A review creates a
   short-lived `pending_approvals` row through
   `ApprovalService.requestSystemApproval`, so the operator sees it through the
   existing push/admin surfaces and WebAuthn consent. The approval's only job is
   to carry the decision back; it is not the durable record. The row is created
   with the system identity `system:skill-review` under the tool name
   `skill_review`, and the decision hook writes the outcome into `skill_reviews`
   and refreshes the catalog so the change is visible immediately.

6. **Dedupe and re-request.** The coordinator remembers the approval id on the
   review row. A pending, unexpired request is reused rather than duplicated; an
   approved request is terminal for that digest; an expired request is replaced.
   A rejection that never reached the decision hook still counts, so a rejected
   review cannot reappear as pending. The scanner reports a held skill on every
   refresh, so an expired request is replaced by the next one. A request names the
   digest it is about, and its decision applies to that digest only. When the files
   change and need a review again, the new request replaces the open one. While two
   replicas hold different versions, each version keeps its own request.

7. **Per-refresh cap.** A single catalog refresh issues at most 20 fresh review
   requests (`DEFAULT_MAX_REVIEW_REQUESTS_PER_REFRESH`). Undecided skills beyond
   the cap stay pending and are requested by a later refresh, so a large batch of
   suspicious skills cannot flood the operator at once.

8. **Fail closed when approvals are unavailable.** The registry treats a missing
   or failing `onReviewNeeded` as "not requested yet" and returns the skill as
   `pending_review` (blocked), not served. Suspicious content is never served
   because the approval channel is down.

9. **Findings are untrusted.** Rule ids, paths, excerpts and any text derived
   from skill content are escaped and truncated in the admin UI (rule 80, file
   160, excerpt 160 characters; findings capped) and never interpolated into
   HTML. They are not placed in push-notification payloads, which carry only the
   approval id, tool and expiry. The scanner strips control and bidirectional
   characters from excerpts before they are stored or shown.

10. **Registry digest check at read time.** Scanning happens at catalog build and
    refresh, but content can change between a listing and a read. `readFile`
    re-reads the file, recomputes its `sha256`, and refuses a body whose digest
    differs from the manifest with a `SkillIntegrityError`. A skill that changes
    on disk is therefore not served under a stale approval.

11. **Configuration.** `skills.scan.enabled` (default `true`) turns the scanner
    off entirely for operators who want plain behavior. `skills.scan.onSuspicious`
    is `review` (default) or `reject`: `reject` blocks a suspicious skill
    outright and never creates an approval request, which is useful for fully
    unattended deployments.

12. **Deterministic rules.** The scanner stays pure, synchronous and fail-closed.
    Beyond the per-line patterns it applies one small module per feature:
    - Base64 blobs are decoded and the result is scanned again at depth 1;
      findings are reported as `decoded:<ruleId>`.
    - `broad-allowed-tools` (high): front matter `allowed-tools` that grants
      `Bash`, `Bash(*)` or `*`.
    - `lifecycle-script` (high): a `package.json` with a `preinstall`,
      `install`, `postinstall` or `prepare` script.
    - `archive-file` (medium): an archive that cannot be inspected. It replaces
      the former `binary-file` rule.
    - Text is normalised with NFKC before matching, and a whole-file
      prompt-injection pass catches phrases that span lines.

13. **Optional semantic review.** `skills.scan.semantic` (default `false`) adds a
    model check for skills that no rule flagged.
    - The model can only escalate. Its answer becomes a medium finding
      `semantic-review`, so the verdict is at most `suspicious`. It never clears
      a deterministic finding and never produces `dangerous`. The model is not
      called when the deterministic verdict is already `dangerous`.
    - It runs only for a skill with no stored review row, so a digest is judged
      once and the result is cached with the row. A stored row that no human has
      decided is rescanned with the pure scanner on the next refresh, and the row
      is updated when the new verdict is worse. Stored semantic findings are
      kept. Rows created before this feature get no semantic pass.
    - The composition root builds the port from `SPLICEDOCK_SKILLS_JUDGE_*`
      (`BASE_URL`, `MODEL`, `API_KEY`, `TIMEOUT_MS`, `MAX_CHARS`) over the same
      transport as the Code Mode judge. `services/skills` does not import
      `services/code-mode`. Enabling the flag without a valid judge
      configuration stops startup; it is never silently off.
    - The skill text is sent as untrusted data between per-request nonce
      markers. Binary files are skipped. Content over `MAX_CHARS` (default
      16000) is not sent and is escalated as `semantic-skipped-too-large`.
    - A refresh makes at most 20 semantic calls. Skills over that budget are
      served as `pending_review` without a stored row and retried on the next
      refresh.
    - When the model is unreachable or answers badly, the skill gets a medium
      `semantic-unavailable` finding and is held as `pending_review` with no
      stored row, so the next refresh retries. Transport error text is never
      shown or stored.
    - The port returns a typed result (`allow`, `escalate`, `unavailable`,
      `too_large`), so outage and size outcomes can never collide with model
      text. A skill whose judge call keeps failing backs off for 2, 4, ... up to
      32 refreshes, so it cannot use up the per-refresh budget of later skills.
      The budget counters are local to each refresh.
14. Hardening of the scanner and review flow:
    - Scanning is bounded. The whole-file prompt-injection pass normalises text
      in a rolling window, so memory does not grow with NFKC expansion. A rule
      may carry a `requires` pattern, checked as an independent linear search
      (the IP-URL `exfil-url` rule needs a credential keyword). Decoded base64
      work has a total character budget, and candidates are decoded from the
      representation that matched, raw or normalised.
    - Stored rows are rescanned for every status. An approval never overrides a
      current `dangerous` verdict; a non-critical worsening keeps the approval.
    - When a concurrent refresh stored the same digest first, the worse of the
      two verdicts is adopted and persisted.

## Consequences

- Clean skills cost one scan per content digest; unchanged content is served
  from the cached decision and never rescanned.
- Suspicious skills are held, not silently served, and the operator can approve
  or reject through the existing approvals channel. Dangerous skills stay
  blocked regardless of a decision.
- Reviews survive approval expiry because they live in their own table; changing
  a skill's bytes invalidates the old decision by construction.
- The heuristic rule set is a backstop, not a sandbox. It reduces the risk of an
  obviously hostile skill; it does not prove that a skill is safe.
- A degraded review store or approval service fails closed, which can withhold
  legitimate skills until the dependency recovers. That is the intended trade.

## Out of scope

- Content sanitisation or rewriting: the gateway never edits a skill.
- Executing or sandboxing bundled scripts: they are never run (ADR 0012).
- A model that decides on its own. The optional semantic check (decision 13)
  can only escalate to human review; the rules stay static and reviewable.
