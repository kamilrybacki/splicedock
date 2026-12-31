import { MCP_JUDGE_CACHE_SCHEMA } from '../mcp-judge-cache.js';
// Final-state Postgres schema. SQLite grows its schema through ALTER-based
// migrations (PRAGMA table_info); Postgres has no legacy installs, so it is
// created in one idempotent step. Keep in sync with SCHEMA in store.ts and
// the SQLite migrations in ./migrations. Epoch-millisecond columns are BIGINT.
import type { SqlDb } from '../../base.js';

const LOCK_KEY = 727274; // arbitrary, serialises concurrent replicas starting up
/** Generous ceiling for one DDL statement during startup migration. */
const MIGRATION_STATEMENT_TIMEOUT_MS = 120_000;
/** How long a booting replica waits for another replica's migration before giving up. */
const MIGRATION_LOCK_WAIT_MS = 10 * 60_000;
const MIGRATION_LOCK_POLL_MS = 250;

export const PG_SCHEMA = `
CREATE TABLE IF NOT EXISTS policy_overrides (
  tool_name TEXT PRIMARY KEY, policy_json TEXT NOT NULL, updated_at BIGINT NOT NULL, updated_by TEXT);
CREATE TABLE IF NOT EXISTS profile_policy_overrides (
  tool_name TEXT NOT NULL, profile TEXT NOT NULL, policy_json TEXT NOT NULL, updated_at BIGINT NOT NULL,
  updated_by TEXT, PRIMARY KEY (tool_name, profile));
CREATE TABLE IF NOT EXISTS metrics_applied_seq (
  replica_id TEXT NOT NULL, tool_name TEXT NOT NULL, seq BIGINT NOT NULL, applied_at BIGINT NOT NULL,
  PRIMARY KEY (replica_id, tool_name));
CREATE TABLE IF NOT EXISTS metrics_snapshots (
  tool_name TEXT PRIMARY KEY, total BIGINT NOT NULL DEFAULT 0, allow BIGINT NOT NULL DEFAULT 0,
  deny BIGINT NOT NULL DEFAULT 0, rule_denies_json TEXT, buckets_60s_json TEXT, buckets_1h_json TEXT,
  last_ts BIGINT, last_duration_ms BIGINT, updated_at BIGINT NOT NULL);
ALTER TABLE metrics_snapshots ADD COLUMN IF NOT EXISTS buckets_1h_anchor BIGINT;
ALTER TABLE metrics_snapshots ADD COLUMN IF NOT EXISTS buckets_1h_from BIGINT;
ALTER TABLE metrics_snapshots ADD COLUMN IF NOT EXISTS buckets_60s_anchor BIGINT;
ALTER TABLE metrics_snapshots ADD COLUMN IF NOT EXISTS buckets_60s_from BIGINT;
CREATE TABLE IF NOT EXISTS pending_approvals (
  id TEXT PRIMARY KEY, tool TEXT NOT NULL, argv_hash TEXT NOT NULL, argv_json TEXT NOT NULL,
  rule TEXT NOT NULL, matched TEXT, status TEXT NOT NULL DEFAULT 'pending',
  requested_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, approved_at BIGINT, approved_by TEXT,
  consumed_at BIGINT, profile TEXT, token_id TEXT, cwd TEXT, reserved_at BIGINT,
  level TEXT NOT NULL DEFAULT 'weak', op_digest TEXT, link_token_hash TEXT, link_expires_at BIGINT,
  link_used_at BIGINT, consent_method TEXT, consent_attempts INTEGER NOT NULL DEFAULT 0, rejected_reason TEXT,
  kind TEXT NOT NULL DEFAULT 'passthrough', exec_started_at BIGINT, exec_finished_at BIGINT, failure_reason TEXT,
  shape_key TEXT, base_shape_key TEXT, grant_id TEXT, approval_context TEXT, execution_success INTEGER);
CREATE INDEX IF NOT EXISTS pending_approvals_lookup ON pending_approvals (tool, argv_hash, status);
CREATE INDEX IF NOT EXISTS pending_approvals_status ON pending_approvals (status, requested_at);
CREATE INDEX IF NOT EXISTS pending_approvals_binding ON pending_approvals (tool, argv_hash, profile, token_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS consent_link ON pending_approvals(link_token_hash);
CREATE INDEX IF NOT EXISTS consent_pending ON pending_approvals(status, expires_at);
CREATE INDEX IF NOT EXISTS pending_approvals_shape ON pending_approvals(shape_key, status, requested_at);
CREATE TABLE IF NOT EXISTS runtime_tools (
  id TEXT PRIMARY KEY, driver TEXT NOT NULL, config_json TEXT NOT NULL, created_at BIGINT NOT NULL, created_by TEXT);
CREATE TABLE IF NOT EXISTS deleted_config_profiles (name TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS runtime_profiles (
  name TEXT PRIMARY KEY, tools_json TEXT NOT NULL, manifest_yaml TEXT,
  revision BIGINT NOT NULL DEFAULT 1, origin TEXT NOT NULL DEFAULT 'runtime',
  created_at BIGINT NOT NULL DEFAULT 0, updated_at BIGINT NOT NULL, updated_by TEXT);
ALTER TABLE runtime_profiles ADD COLUMN IF NOT EXISTS manifest_yaml TEXT;
ALTER TABLE runtime_profiles ADD COLUMN IF NOT EXISTS revision BIGINT NOT NULL DEFAULT 1;
ALTER TABLE runtime_profiles ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'runtime';
ALTER TABLE runtime_profiles ADD COLUMN IF NOT EXISTS created_at BIGINT NOT NULL DEFAULT 0;
UPDATE runtime_profiles SET created_at = updated_at WHERE created_at = 0;
CREATE TABLE IF NOT EXISTS profile_tokens (
  id TEXT PRIMARY KEY, profile TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at BIGINT NOT NULL,
  last_used_at BIGINT, expires_at BIGINT, revoked_at BIGINT, revoked_reason TEXT, revoked_by TEXT,
  created_by TEXT, rotated_from TEXT, agent TEXT);
ALTER TABLE profile_tokens ADD COLUMN IF NOT EXISTS agent TEXT;
CREATE INDEX IF NOT EXISTS profile_tokens_hash ON profile_tokens (token_hash);
CREATE INDEX IF NOT EXISTS profile_tokens_lifecycle ON profile_tokens (revoked_at, expires_at);
CREATE TABLE IF NOT EXISTS webauthn_credentials(id TEXT PRIMARY KEY, public_key BYTEA NOT NULL, sign_count BIGINT NOT NULL,
  label TEXT NOT NULL, created_at BIGINT NOT NULL, last_used_at BIGINT, revoked_at BIGINT, trust_policy TEXT);
CREATE TABLE IF NOT EXISTS consent_challenges(id TEXT PRIMARY KEY, approval_id TEXT NOT NULL, challenge_hash TEXT NOT NULL,
  purpose TEXT NOT NULL, expires_at BIGINT NOT NULL, used_at BIGINT);
CREATE TABLE IF NOT EXISTS consent_credentials(token_id TEXT PRIMARY KEY, secret_hash TEXT NOT NULL,
  created_at BIGINT NOT NULL, rotated_at BIGINT, revoked_at BIGINT);
CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS breaker_state(scope TEXT PRIMARY KEY, family TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'closed',
  opened_at BIGINT NOT NULL DEFAULT 0, cooldown_until BIGINT NOT NULL DEFAULT 0, trip_count INTEGER NOT NULL DEFAULT 0,
  window_at BIGINT NOT NULL, denials INTEGER NOT NULL DEFAULT 0, probes INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS breaker_buckets(scope TEXT NOT NULL, second BIGINT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(scope, second));
CREATE INDEX IF NOT EXISTS breaker_buckets_age ON breaker_buckets(second);
CREATE TABLE IF NOT EXISTS breaker_audit(id BIGSERIAL PRIMARY KEY, ts BIGINT, scope TEXT, event TEXT, actor TEXT);
CREATE TABLE IF NOT EXISTS breaker_probe_ids(scope TEXT NOT NULL, approval_id TEXT NOT NULL, PRIMARY KEY(scope, approval_id));
CREATE TABLE IF NOT EXISTS breaker_migrations(version TEXT PRIMARY KEY);
INSERT INTO breaker_migrations(version) VALUES ('strong-recovery-v1') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS standing_grants (
  id TEXT PRIMARY KEY, profile TEXT NOT NULL, token_id TEXT NOT NULL, tool TEXT NOT NULL,
  verb_path TEXT NOT NULL, resource_kind TEXT NOT NULL, namespace TEXT NOT NULL,
  object_count_max INTEGER NOT NULL DEFAULT 5, flags_allowed TEXT NOT NULL,
  created_at BIGINT NOT NULL, created_by TEXT NOT NULL, source_approval TEXT,
  context_refs TEXT NOT NULL, expires_at BIGINT NOT NULL, revoked_at BIGINT, revoked_by TEXT,
  suspended_at BIGINT, use_count INTEGER NOT NULL DEFAULT 0, use_count_max INTEGER NOT NULL DEFAULT 200,
  consecutive_failures INTEGER NOT NULL DEFAULT 0, last_used_at BIGINT, name_prefix TEXT);
ALTER TABLE standing_grants ADD COLUMN IF NOT EXISTS name_prefix TEXT;
CREATE INDEX IF NOT EXISTS standing_grants_lookup ON standing_grants(tool, verb_path, profile, token_id, expires_at);
CREATE TABLE IF NOT EXISTS grant_exceptions(tool TEXT NOT NULL, verb_path TEXT NOT NULL DEFAULT '*',
  added_at BIGINT NOT NULL, added_by TEXT NOT NULL, PRIMARY KEY(tool, verb_path));
CREATE TABLE IF NOT EXISTS grant_blocks(shape_key TEXT PRIMARY KEY, until BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS grant_settings(key TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS skill_reviews (
  skill_path TEXT NOT NULL, aggregate_digest TEXT NOT NULL, verdict TEXT NOT NULL, findings_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', approval_id TEXT, decided_by TEXT, decided_at BIGINT,
  created_at BIGINT NOT NULL, PRIMARY KEY (skill_path, aggregate_digest));
CREATE INDEX IF NOT EXISTS skill_reviews_status ON skill_reviews (status, created_at);
CREATE TABLE IF NOT EXISTS skill_usage (
  skill TEXT NOT NULL, profile TEXT NOT NULL, hour BIGINT NOT NULL, reads BIGINT NOT NULL DEFAULT 0,
  last_ts BIGINT NOT NULL, PRIMARY KEY (skill, profile, hour));
CREATE INDEX IF NOT EXISTS skill_usage_hour ON skill_usage (hour);
CREATE TABLE IF NOT EXISTS mcp_generations (
  subject_key TEXT PRIMARY KEY, subject_digest TEXT NOT NULL, generation BIGINT NOT NULL,
  admitted_generation BIGINT, admitted_assessment_id TEXT, updated_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS mcp_assessments (
  id TEXT PRIMARY KEY, subject_key TEXT NOT NULL, subject_digest TEXT NOT NULL, generation BIGINT NOT NULL,
  verdict TEXT NOT NULL, action TEXT NOT NULL, findings_json TEXT NOT NULL, created_at BIGINT NOT NULL);
ALTER TABLE mcp_generations ADD COLUMN IF NOT EXISTS admitted_evidence TEXT;
ALTER TABLE mcp_generations ADD COLUMN IF NOT EXISTS assess_seq BIGINT NOT NULL DEFAULT 0;
ALTER TABLE mcp_generations ADD COLUMN IF NOT EXISTS applied_seq BIGINT NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS mcp_assessments_subject ON mcp_assessments (subject_key, created_at);
CREATE INDEX IF NOT EXISTS mcp_assessments_recent ON mcp_assessments (created_at, id);
CREATE TABLE IF NOT EXISTS mcp_reviews (
  subject_key TEXT NOT NULL, subject_digest TEXT NOT NULL, findings_digest TEXT NOT NULL, findings_json TEXT, manifest_json TEXT,
  status TEXT NOT NULL DEFAULT 'pending', decided_by TEXT, decided_at BIGINT, created_at BIGINT NOT NULL,
  PRIMARY KEY (subject_key, subject_digest, findings_digest));
ALTER TABLE mcp_reviews ADD COLUMN IF NOT EXISTS findings_json TEXT;
ALTER TABLE mcp_reviews ADD COLUMN IF NOT EXISTS manifest_json TEXT;
CREATE TABLE IF NOT EXISTS mcp_admissions (
  id BIGSERIAL PRIMARY KEY, subject_key TEXT NOT NULL, subject_digest TEXT NOT NULL,
  generation BIGINT NOT NULL, assessment_id TEXT NOT NULL, admitted_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS mcp_subject_indicators (
  subject_key TEXT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (subject_key, kind, value));
CREATE TABLE IF NOT EXISTS dockwatch_leases (source TEXT PRIMARY KEY, holder TEXT NOT NULL, expires_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS dockwatch_feed_runs (
  id TEXT PRIMARY KEY, source TEXT NOT NULL, url_template TEXT NOT NULL, started_at BIGINT NOT NULL,
  finished_at BIGINT, status TEXT NOT NULL DEFAULT 'running', detail TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS dockwatch_snapshots (
  source TEXT NOT NULL, revision BIGINT NOT NULL, run_id TEXT NOT NULL, published_at BIGINT NOT NULL,
  PRIMARY KEY (source, revision));
CREATE TABLE IF NOT EXISTS dockwatch_indicators (
  source TEXT NOT NULL, revision BIGINT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL, severity TEXT NOT NULL,
  PRIMARY KEY (source, revision, kind, value));
CREATE TABLE IF NOT EXISTS dockwatch_assertions (
  source TEXT NOT NULL, revision BIGINT NOT NULL, advisory_id TEXT NOT NULL, package_key TEXT NOT NULL,
  withdrawn BIGINT NOT NULL, PRIMARY KEY (source, revision, advisory_id, package_key));
CREATE TABLE IF NOT EXISTS dockwatch_changes (
  source TEXT NOT NULL, revision BIGINT NOT NULL, kind TEXT NOT NULL, created_at BIGINT NOT NULL,
  PRIMARY KEY (source, revision));
CREATE TABLE IF NOT EXISTS dockwatch_metadata_cache (
  key TEXT PRIMARY KEY, value_json TEXT NOT NULL, fetched_at BIGINT NOT NULL, expires_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS dockwatch_source_versions (
  id TEXT NOT NULL, version BIGINT NOT NULL, definition_json TEXT NOT NULL,
  created_at BIGINT NOT NULL, created_by TEXT NOT NULL, PRIMARY KEY (id, version));
CREATE TABLE IF NOT EXISTS dockwatch_source_state (
  id TEXT PRIMARY KEY, active_version BIGINT, mode TEXT NOT NULL DEFAULT 'audit', updated_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS tool_proposals (
  id TEXT PRIMARY KEY, tool_id TEXT NOT NULL, driver TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  proposal_json TEXT NOT NULL, auth_requirement_json TEXT, rationale TEXT,
  findings_json TEXT NOT NULL DEFAULT '[]', matching_profiles_json TEXT NOT NULL DEFAULT '[]',
  proposed_by TEXT NOT NULL, created_at BIGINT NOT NULL, decided_at BIGINT, decided_by TEXT, decision_note TEXT);
CREATE INDEX IF NOT EXISTS idx_tool_proposals_status_created ON tool_proposals (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tool_proposals_tool_status ON tool_proposals (tool_id, status);
CREATE TABLE IF NOT EXISTS runtime_settings (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at BIGINT NOT NULL, updated_by TEXT NOT NULL);
${MCP_JUDGE_CACHE_SCHEMA}
CREATE TABLE IF NOT EXISTS mcp_sensitivity (
  profile TEXT NOT NULL, agent TEXT NOT NULL, token_id TEXT NOT NULL, expires_at BIGINT NOT NULL,
  PRIMARY KEY (profile, agent, token_id));
CREATE TABLE IF NOT EXISTS mcp_server_tools (
  subject_key TEXT PRIMARY KEY, subject_digest TEXT NOT NULL, address TEXT NOT NULL, tools_json TEXT NOT NULL, outside_text INTEGER,
  revision BIGINT NOT NULL, updated_at BIGINT NOT NULL, updated_by TEXT);
CREATE TABLE IF NOT EXISTS mcp_outside_text (
  profile TEXT NOT NULL, agent TEXT NOT NULL, token_id TEXT NOT NULL, source TEXT NOT NULL, expires_at BIGINT NOT NULL,
  PRIMARY KEY (profile, agent, token_id));
CREATE TABLE IF NOT EXISTS mcp_change_counts (
  day INTEGER NOT NULL, source TEXT NOT NULL, tool TEXT NOT NULL, kind TEXT NOT NULL, calls BIGINT NOT NULL,
  PRIMARY KEY (day, source, tool, kind));
CREATE TABLE IF NOT EXISTS mcp_replay_projections (
  profile TEXT NOT NULL, run_id TEXT NOT NULL, phase TEXT NOT NULL, seq INTEGER NOT NULL,
  tool TEXT NOT NULL, kind TEXT NOT NULL, method TEXT NOT NULL, target TEXT NOT NULL,
  body_digest TEXT NOT NULL, bytes INTEGER NOT NULL, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL,
  PRIMARY KEY (profile, run_id, phase, seq)
  );
CREATE TABLE IF NOT EXISTS audit_events (
  id BIGSERIAL PRIMARY KEY, ts BIGINT NOT NULL, tool TEXT NOT NULL, decision TEXT NOT NULL,
  rule TEXT, argv_len INTEGER NOT NULL, request_id TEXT);
CREATE INDEX IF NOT EXISTS audit_events_ts ON audit_events (ts DESC, id DESC);
CREATE INDEX IF NOT EXISTS audit_events_tool_ts ON audit_events (tool, ts DESC, id DESC);
CREATE INDEX IF NOT EXISTS audit_events_decision_ts ON audit_events (decision, ts DESC, id DESC);
-- System 1 shadow mode was removed in 7.2.0; drop its log table.
DROP TABLE IF EXISTS s1_shadow_log;
`;

/**
 * Create the schema idempotently, serialised across replicas.
 *
 * Everything runs in ONE transaction so it stays on one pooled connection:
 * the lock is transaction-scoped (released on COMMIT/ROLLBACK, never leaked to
 * a different connection), and the DDL is atomic. The lock is polled with
 * pg_try_advisory_xact_lock (each attempt returns at once) rather than a
 * blocking wait, so neither the pool's server-side lock/statement timeouts
 * nor its client-side query timeout cut a waiting replica's startup short.
 */
export async function migratePostgres(db: SqlDb): Promise<void> {
  await db.transaction(async () => {
    await db.exec(`SET LOCAL lock_timeout = 0; SET LOCAL statement_timeout = ${MIGRATION_STATEMENT_TIMEOUT_MS}`);
    await acquireMigrationLock(db);
    // The pool's client-side query timeout would otherwise cut the DDL short
    // long before the raised server-side statement_timeout.
    await db.exec(PG_SCHEMA, { timeoutMs: MIGRATION_STATEMENT_TIMEOUT_MS });
    if (!await db.prepare("SELECT 1 FROM grant_settings WHERE key='exceptions_seeded'").get()) {
      for (const verb of ['drain', 'cordon', 'uncordon']) {
        await db.prepare('INSERT OR IGNORE INTO grant_exceptions VALUES (?,?,?,?)').run('kubectl', verb, Date.now(), 'default');
      }
      await db.prepare("INSERT INTO grant_settings VALUES ('exceptions_seeded') ON CONFLICT DO NOTHING").run();
    }
  })();
}

async function acquireMigrationLock(db: SqlDb): Promise<void> {
  const deadline = Date.now() + MIGRATION_LOCK_WAIT_MS;
  for (;;) {
    const row = await db.prepare('SELECT pg_try_advisory_xact_lock(?) AS ok').get(LOCK_KEY) as { ok: boolean };
    if (row.ok) return;
    if (Date.now() >= deadline) {
      throw new Error(`schema migration lock not acquired within ${MIGRATION_LOCK_WAIT_MS} ms`);
    }
    await new Promise((r) => setTimeout(r, MIGRATION_LOCK_POLL_MS));
  }
}
