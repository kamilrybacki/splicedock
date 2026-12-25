// Persistence ports for Splicedock's own state (policy overrides, runtime
// tools/profiles, profile tokens, metrics snapshots, approvals).
//
// Application services depend on these narrow repository interfaces; the
// SQLite/Postgres-backed `SplicedockStore` adapter implements all of them.
// Row shapes live here so callers never import the adapter module.

import type { ToolAccessPolicy, ProfileConfig, ToolConfig } from '../../config/types.js';
import type { SqlDb } from './sql/database.js';

export interface PolicyOverrideRow {
  tool_name: string;
  policy: ToolAccessPolicy;
  updated_at: number;
  updated_by: string | null;
}

export interface MetricsSnapshotRow {
  tool_name: string;
  total: number;
  allow: number;
  deny: number;
  rule_denies: Record<string, number>;
  buckets_60s: number[];
  /** Absolute minute index of buckets_60s[59]; null for legacy rows with no anchor. */
  buckets_60s_anchor?: number | null;
  /** First absolute minute whose count is trustworthy (earlier minutes are unknown). */
  buckets_60s_from?: number | null;
  buckets_1h: number[];
  /** Absolute hour index of buckets_1h[23]; null for legacy rows with no anchor. */
  buckets_1h_anchor?: number | null;
  /** First absolute hour whose count is trustworthy (earlier hours are unknown). */
  buckets_1h_from?: number | null;
  last_ts: number | null;
  last_duration_ms: number | null;
  updated_at: number;
}

/** Increments accrued by one replica since its last flush. */
export interface MetricsDelta {
  tool_name: string;
  total: number;
  allow: number;
  deny: number;
  rule_denies: Record<string, number>;
  buckets_60s: number[];
  /** Minute windows are merged by absolute minute: anchor = minute of buckets_60s[59]. */
  buckets_60s_anchor?: number | null;
  buckets_60s_from?: number | null;
  buckets_1h: number[];
  /** Hour windows are merged by absolute hour: anchor = hour of buckets_1h[23]. */
  buckets_1h_anchor?: number | null;
  buckets_1h_from?: number | null;
  last_ts: number | null;
  last_duration_ms: number | null;
  /**
   * Idempotency token: the store applies a delta only if `seq` is greater than the
   * last seq applied for (replica_id, tool_name), so a retry of a delta that already
   * committed is not counted twice. Omit both to always apply.
   */
  replica_id?: string;
  seq?: number;
}

export type RuntimeToolDriver = 'http' | 'cli' | 'mcp_proxy';

export interface RuntimeToolRow {
  id: string;
  driver: RuntimeToolDriver;
  config: ToolConfig;
  created_at: number;
  created_by: string | null;
}

export type ProfileOrigin = 'file' | 'runtime';

export interface RuntimeProfileRow {
  name: string;
  /** Legacy compatibility data and read fallback. Saves always write the full parsed profile too. */
  tools: string[];
  manifest_yaml: string | null;
  revision: number;
  origin: ProfileOrigin;
  /** Epoch ms of the first insert; never changes on update, so a delete-and-recreate is distinguishable (revisions reset). */
  created_at: number;
  updated_at: number;
  updated_by: string | null;
}

export type RuntimeProfileWriteResult =
  | { status: 'ok'; row: RuntimeProfileRow }
  | { status: 'conflict'; current: RuntimeProfileRow | null };

/** A profile token as listed to admins — never carries the token or its hash. */
export interface ProfileTokenRow {
  id: string;
  profile: string;
  created_at: number;
  last_used_at: number | null;
  expires_at: number | null;
  revoked_at: number | null;
  revoked_reason: string | null;
  revoked_by: string | null;
  created_by: string | null;
  rotated_from: string | null;
  /** Operator-set agent label; NULL for legacy tokens. */
  agent: string | null;
}

export interface RuntimeFingerprint {
  readonly tools: string;
  readonly profiles: string;
  readonly policy: string;
  readonly 'mcp-guard'?: string;
}

export interface ApprovalRowInsert {
  id: string;
  tool: string;
  argv_hash: string;
  argv_json: string;
  rule: string;
  matched: string | null;
  requested_at: number;
  expires_at: number;
  /** Caller binding: profile + non-secret token id. */
  profile: string;
  token_id: string;
  /** Realpath of the directory the command will be spawned in. */
  cwd: string;
}

export interface ApprovalRow {
  id: string;
  tool: string;
  argv_hash: string;
  argv: string[];
  rule: string;
  matched: string | null;
  status: 'pending' | 'approved' | 'reserved' | 'rejected' | 'expired' | 'consumed' | 'failed';
  requested_at: number;
  expires_at: number;
  approved_at: number | null;
  approved_by: string | null;
  consumed_at: number | null;
  /** Profile the request was made under (null for pre-binding rows). token_id is never exposed. */
  profile: string | null;
  /** Resolved working directory (null for rows created before the cwd binding; never consumable). */
  cwd: string | null;
  approval_context?: string | null;
  /** `strong` needs a security key. */
  level?: 'weak' | 'strong';
  /** How it was approved; null until then. */
  consent_method?: string | null;
}

export interface ToolCount {
  tool: string;
  count: number;
}

/** Access to the shared SQL handle for application modules that own their own tables. */
export interface SqlDatabaseProvider {
  consentDatabase(): SqlDb;
}

export interface PolicyOverrideRepository {
  getPolicyOverride(tool: string): Promise<ToolAccessPolicy | null>;
  setPolicyOverride(tool: string, policy: ToolAccessPolicy, updatedBy: string | null): Promise<void>;
  deletePolicyOverride(tool: string): Promise<boolean>;
  getProfilePolicyOverride(tool: string, profile: string): Promise<ToolAccessPolicy | null>;
  listProfilePolicyOverrideProfiles(tool: string): Promise<string[]>;
  setProfilePolicyOverride(tool: string, profile: string, policy: ToolAccessPolicy, updatedBy: string | null): Promise<void>;
  deleteProfilePolicyOverride(tool: string, profile: string): Promise<boolean>;
}

export interface RuntimeToolRepository {
  listRuntimeTools(): Promise<RuntimeToolRow[]>;
  /** False, and nothing is stored, when the id belongs to the other kind: an MCP server `a__b` and a tool `b` in the namespace `a` share it. */
  upsertRuntimeTool(id: string, driver: RuntimeToolDriver, config: ToolConfig, createdBy?: string | null): Promise<boolean>;
  /** Deletes the tool with this id, or the MCP server when `driver` says so. */
  deleteRuntimeTool(id: string, driver?: 'mcp_proxy'): Promise<boolean>;
}

export interface RuntimeProfileRepository {
  listRuntimeProfiles(): Promise<RuntimeProfileRow[]>;
  saveRuntimeProfile(
    name: string,
    profile: ProfileConfig,
    manifest: string,
    updatedBy: string | null,
    baseRevision: number,
    origin?: ProfileOrigin,
  ): Promise<RuntimeProfileWriteResult>;
  isConfigProfileDeleted(name: string): Promise<boolean>;
}

export interface ProfileTokenRepository extends SqlDatabaseProvider {
  configureTokenTouch(seconds: number): void;
  listProfileTokens(): Promise<ProfileTokenRow[]>;
  sweepInactiveTokens(
    now: number,
    mode: 'observe' | 'enforce',
    days?: number,
  ): Promise<{ revoked: number; wouldRevoke: number }>;
}

export interface MetricsRepository {
  addMetricsDelta(delta: MetricsDelta): Promise<MetricsSnapshotRow>;
  listMetricsSnapshots(): Promise<MetricsSnapshotRow[]>;
}

/** One per-hour bucket of SKILL.md reads for a skill/profile pair. */
export interface SkillUsageRow {
  /** Skill registry path, never the frontmatter name. */
  skill: string;
  profile: string;
  /** Absolute hour index (epoch ms / 3_600_000). */
  hour: number;
  reads: number;
  last_ts: number;
}

/** Additive usage store; every replica writes deltas into the shared buckets. */
export interface SkillUsageRepository {
  addSkillUsage(rows: readonly SkillUsageRow[]): Promise<void>;
  listSkillUsage(sinceHour: number): Promise<SkillUsageRow[]>;
  pruneSkillUsage(beforeHour: number): Promise<void>;
}

export interface ApprovalRepository extends SqlDatabaseProvider {
  insertApproval(row: ApprovalRowInsert): Promise<void>;
  findPendingFor(
    tool: string,
    argv_hash: string,
    profile: string,
    token_id: string,
    cwd: string,
    now: number,
    lock?: boolean,
  ): Promise<{ id: string; expires_at: number } | null>;
  reserveBoundApproval(
    tool: string,
    argv_hash: string,
    profile: string,
    token_id: string,
    cwd: string,
    now: number,
    allowStrong?: boolean,
    requireStrong?: boolean,
  ): Promise<string | null>;
  findApprovedAnyBinding(tool: string, argv_hash: string, now: number): Promise<string | null>;
  finalizeApproval(id: string, now: number): Promise<boolean>;
  releaseApproval(id: string): Promise<boolean>;
  expireStaleReservations(cutoff: number): Promise<ToolCount[]>;
  approveApproval(id: string, by: string | null, now: number): Promise<boolean>;
  rejectApproval(id: string, by: string | null, now: number): Promise<boolean>;
  getApproval(id: string): Promise<ApprovalRow | null>;
  listApprovals(opts?: { status?: string; limit?: number }): Promise<ApprovalRow[]>;
  expireOverdueByTool(now: number): Promise<ToolCount[]>;
}

export type SkillReviewStatus = 'pending' | 'approved' | 'rejected';
export type SkillReviewDecision = 'approved' | 'rejected';

/**
 * Durable outcome of scanning one skill at one content digest. Unlike
 * pending_approvals (whose rows expire), a review binds (skill_path,
 * aggregate_digest) and survives so a re-scan of unchanged content reuses the
 * operator's decision and changed content starts a fresh pending review.
 */
export interface SkillReviewRow {
  skill_path: string;
  aggregate_digest: string;
  verdict: string;
  findings_json: string;
  status: SkillReviewStatus;
  approval_id: string | null;
  decided_by: string | null;
  decided_at: number | null;
  created_at: number;
}

export interface SkillReviewRepository {
  getSkillReview(skillPath: string, aggregateDigest: string): Promise<SkillReviewRow | null>;
  /** Insert a pending review, or return the existing row for this (path, digest) unchanged. */
  upsertPendingSkillReview(
    skillPath: string,
    aggregateDigest: string,
    verdict: string,
    findingsJson: string,
    now: number,
  ): Promise<SkillReviewRow>;
  setSkillReviewApprovalId(skillPath: string, aggregateDigest: string, approvalId: string | null): Promise<boolean>;
  /** Move a review out of pending exactly once; a decided review is never re-decided. */
  decideSkillReview(
    skillPath: string,
    aggregateDigest: string,
    status: SkillReviewDecision,
    by: string | null,
    now: number,
  ): Promise<boolean>;
  /** Rewrite verdict and findings of a still-pending row; a decided row is never changed. */
  updateSkillReviewScan(
    skillPath: string,
    aggregateDigest: string,
    verdict: string,
    findingsJson: string,
  ): Promise<boolean>;
  listSkillReviews(opts?: { status?: SkillReviewStatus }): Promise<SkillReviewRow[]>;
}

export type ToolProposalStatus = 'pending' | 'approved' | 'rejected';

export interface ToolProposalRow {
  id: string;
  tool_id: string;
  driver: RuntimeToolDriver;
  status: ToolProposalStatus;
  proposal_json: string;
  auth_requirement_json: string | null;
  rationale: string | null;
  findings_json: string;
  matching_profiles_json: string;
  proposed_by: string;
  created_at: number;
  decided_at: number | null;
  decided_by: string | null;
  decision_note: string | null;
}

export interface ToolProposalInsert {
  id: string;
  tool_id: string;
  driver: RuntimeToolDriver;
  proposal_json: string;
  auth_requirement_json: string | null;
  rationale: string | null;
  findings_json: string;
  matching_profiles_json: string;
  proposed_by: string;
  created_at: number;
}

export interface ToolProposalRepository {
  insertToolProposal(row: ToolProposalInsert): Promise<ToolProposalRow>;
  getToolProposal(id: string): Promise<ToolProposalRow | null>;
  listToolProposals(opts?: { status?: ToolProposalStatus; limit?: number }): Promise<ToolProposalRow[]>;
  hasPendingToolProposal(toolId: string): Promise<boolean>;
  countPendingToolProposals(): Promise<number>;
  resolveToolProposal(
    id: string,
    status: 'approved' | 'rejected',
    by: string | null,
    now: number,
    note?: string | null,
  ): Promise<boolean>;
}

export interface AuditEventRow {
  ts: number;
  tool: string;
  decision: 'allow' | 'deny' | 'approval';
  rule?: string;
  argv_len: number;
  request_id?: string;
}

export interface AuditRepository {
  appendAuditEvents(entries: readonly AuditEventRow[]): Promise<void>;
  listAuditEvents(limit: number, opts?: { tool?: string; decision?: 'allow' | 'deny' | 'approval' }): Promise<AuditEventRow[]>;
  pruneAuditEvents(keepLatest: number): Promise<void>;
}

export interface RuntimeFingerprintSource {
  runtimeFingerprint(): Promise<RuntimeFingerprint>;
}
