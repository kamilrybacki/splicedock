// Shared type definitions for the admin WebUI.

import type { AdminTokenSet } from '../auth.js';
import type { AuditEntry } from '../../../../audit/base.js';
import type { InvalidationPublisher } from '../../../../../contracts/outbound/invalidation/bus.js';
import type { ToolProposalView } from '../../../../tools/adapters/proposals.js';
import type { OutsideTextPort } from '../routes/outside-text.js';

/** One untrusted finding from the skill scanner. Rendered escaped and truncated. */
export interface SkillReviewFindingView {
  ruleId: string;
  severity: string;
  file: string;
  line: number;
  excerpt: string;
}

/** The skill path and scanner findings behind one `skill_review` approval. */
export interface SkillReviewView {
  skill_path: string;
  findings: SkillReviewFindingView[];
}

/** Read-only skills catalog summary for the config page. Supplied by the
 *  composition root so the admin layer never imports the skills service. */
export interface SkillsStatus {
  enabled: boolean;
  /** Skills that passed validation and are served. */
  count: number;
  /** Skills refused by the last catalog scan, with findings for review holds. */
  rejections: Array<{ path: string; reason: string; findings?: SkillReviewFindingView[] }>;
}

/** Reads of one skill over the last 24 hours (shared across replicas). */
export interface SkillUsageView {
  reads24h: number;
  /** Epoch ms of the newest recorded read. */
  lastRead: number;
}

/** Read side of the skill usage recorder; supplied by the composition root. */
export interface SkillUsagePort {
  /** Usage per skill path; skills never read are absent. */
  stats(): Promise<ReadonlyMap<string, SkillUsageView>>;
}

/** One discovery-hint link (ADR 0019): a tool and where the link came from. */
export interface SkillLinkView {
  tool: string;
  source: 'override' | 'reference';
}

/** Read side of discovery hints; supplied by the composition root. */
export interface SkillLinksPort {
  /** Linked tools per skill path; undefined while hints are off. */
  links(): Promise<ReadonlyMap<string, readonly SkillLinkView[]> | undefined>;
}

/** One served skill, with the profiles whose `skills` globs let them use it. */
export interface SkillsCatalogServed {
  name: string;
  description: string;
  path: string;
  uri: string;
  /** Aggregate digest over the skill's files (`sha256:<hex>`). */
  digest: string;
  fileCount: number;
  totalBytes: number;
  profiles: string[];
}

/** A skill the registry refused to serve, joined to its review (if any). */
export interface SkillsCatalogRejection {
  path: string;
  /** Registry reason: `pending_review`, `blocked` or a validation reason. */
  reason: string;
  message: string;
  findings: SkillReviewFindingView[];
  /** The `skill_review` approval an operator decides; null when none exists. */
  approvalId: string | null;
}

/** Full skills catalog for `/admin/skills`. Per-pod: it reflects the replica
 *  that rendered the page. Supplied by the composition root. */
export interface SkillsCatalog {
  enabled: boolean;
  /** Hostname of the pod answering this request. */
  pod: string;
  /** Epoch ms of the last successful refresh; null before the first. */
  lastRefreshedAt: number | null;
  served: SkillsCatalogServed[];
  rejections: SkillsCatalogRejection[];
}

/** Outcome of a rescan, reported by `POST /admin/skills/refresh`. */
export interface SkillsRefreshResult {
  count: number;
  rejections: number;
}

/** Request body of `POST /admin/skills/upload` after route-level shape validation. */
export interface SkillsUploadBody {
  name: string;
  replace: boolean;
  files: Array<{ path: string; b64: string }>;
}

/** Result of an upload, mirrored structurally from the skills service. */
export type SkillsUploadOutcome =
  | {
      ok: true;
      name: string;
      digest: string;
      verdict: string;
      state: string;
      reason?: string;
      message?: string;
      refreshFailed?: true;
    }
  | {
      ok: false;
      status: 400 | 409 | 422 | 500 | 503;
      code: string;
      message: string;
      findings?: SkillReviewFindingView[];
    };

/** Skill upload capability. Present only when upload is enabled; the composition
 *  root supplies it so the admin layer never imports the skills service. */
export interface SkillsUploadPort {
  /** Fastify `bodyLimit` for the upload route, derived from the skills limits. */
  bodyLimit: number;
  limits: { maxFiles: number; maxTotalBytes: number };
  upload(body: SkillsUploadBody): Promise<SkillsUploadOutcome>;
}

type SkillsFailureStatus = 400 | 404 | 409 | 500 | 503;

/** Failure shared by the contents and withdraw ports; mirrored from the skills service. */
export interface SkillsPortFailure {
  ok: false;
  status: SkillsFailureStatus;
  code: string;
  message: string;
}

export type SkillsContentsListOutcome =
  | { ok: true; path: string; files: { path: string; size: number }[]; more: number }
  | SkillsPortFailure;

export type SkillsContentsReadOutcome =
  | { ok: true; path: string; file: string; kind: 'text'; size: number; text: string }
  | { ok: true; path: string; file: string; kind: 'binary'; size: number }
  | { ok: true; path: string; file: string; kind: 'too_large'; size: number; limit: number }
  | SkillsPortFailure;

/** Read-only view of a served skill's files. Present whenever skills are wired. */
export interface SkillsContentsPort {
  list(path: string): Promise<SkillsContentsListOutcome>;
  read(path: string, file: string): Promise<SkillsContentsReadOutcome>;
}

export type SkillsWithdrawOutcome =
  | {
      ok: true;
      name: string;
      trashEntry: string;
      state: 'withdrawn' | 'still_served';
      message?: string;
      refreshFailed?: boolean;
    }
  | SkillsPortFailure;

/** Recoverable withdraw (move to the root's `.trash`). Present only when upload is enabled. */
export interface SkillsWithdrawPort {
  withdraw(name: string): Promise<SkillsWithdrawOutcome>;
  /** Paths of the skills that can be withdrawn; bundled skills and other roots are not among them. */
  withdrawable(): Promise<readonly string[]>;
}

/** Structural Dockwatch status port (admin layer must not import dockwatch/mcp-guard). */
export interface DockwatchWebPort {
  readonly maxAgeMs: number;
  sources(): Promise<ReadonlyArray<{
    readonly source: string;
    readonly revision: number | null;
    readonly publishedAt: number | null;
    readonly fresh: boolean;
    readonly indicatorCounts: Readonly<Record<string, number>>;
  }>>;
  /** Recent feed runs and guard decisions, newest first. Absent when no event log is wired. */
  events?(limit: number): Promise<ReadonlyArray<{
    readonly at: number;
    readonly level: 'ok' | 'info' | 'warn' | 'error';
    readonly category: 'feed' | 'guard';
    readonly subject: string;
    readonly message: string;
    readonly count: number;
  }>>;
}

/** Structural runtime feature-toggle port (admin layer must not import runtime-settings). */
export interface FeatureToggleView {
  readonly key: string;
  readonly label: string;
  readonly description: string;
  readonly warning?: string;
  readonly enabled: boolean;
  /** False when the feature cannot act on this gateway (e.g. no feeds configured). */
  readonly available: boolean;
  readonly updatedAt: number | null;
  readonly updatedBy: string | null;
}

export interface FeatureTogglesPort {
  list(): Promise<readonly FeatureToggleView[]>;
  set(key: string, enabled: boolean, actor: string): Promise<{ ok: true } | { ok: false; reason: 'unknown' | 'unavailable' }>;
}

/**
 * Write-only operator secrets (Config → API keys). The value is accepted by `set` and never
 * returned: a view carries only where the effective value comes from.
 */
export interface SecretFieldView {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  /** Env var that, when set, overrides the stored value. */
  readonly envName: string;
  readonly state: 'env' | 'ui' | 'unreadable' | 'missing';
  readonly envSet: boolean;
  readonly uiStored: 'set' | 'unreadable' | 'none';
  /** False when a value cannot be stored on this gateway (no admin token to derive the key from). */
  readonly available: boolean;
  readonly updatedAt: number | null;
  readonly updatedBy: string | null;
}

export interface FeatureSecretsPort {
  list(): Promise<readonly SecretFieldView[]>;
  set(id: string, value: string, actor: string): Promise<{ ok: true } | { ok: false; reason: 'unknown' | 'invalid' | 'unavailable' }>;
  clear(id: string, actor: string): Promise<{ ok: true } | { ok: false; reason: 'unknown' | 'unavailable' }>;
}

/** Structural mirror of the skill-scan policy (admin layer must not import skills). */
export interface ScanPolicyShape {
  readonly version: number;
  readonly builtins: Readonly<Record<string, { readonly enabled?: boolean; readonly severity?: 'low' | 'medium' | 'high' | 'critical' }>>;
  readonly custom: ReadonlyArray<{
    readonly id: string; readonly description: string; readonly pattern: string; readonly requires?: string;
    readonly flags: string; readonly severity: 'low' | 'medium' | 'high' | 'critical'; readonly enabled: boolean;
  }>;
  readonly judge: {
    readonly enabled: boolean; readonly baseUrl?: string; readonly model?: string;
    readonly timeoutMs?: number; readonly maxChars?: number;
    readonly criteria: ReadonlyArray<{ readonly id: string; readonly name: string; readonly prompt: string; readonly severity: 'low' | 'medium' | 'high'; readonly enabled: boolean }>;
  };
  readonly exemptions: ReadonlyArray<{ readonly path: string; readonly note: string }>;
}

export interface ScanPolicyView {
  readonly policy: ScanPolicyShape;
  /** Shipped rules the operator may disable or retune. */
  readonly builtins: ReadonlyArray<{ readonly id: string; readonly severity: 'low' | 'medium' | 'high' | 'critical'; readonly description: string }>;
  /** Always-on checks that no policy changes. */
  readonly fixedChecks: ReadonlyArray<{ readonly id: string; readonly description: string }>;
  /** Skills served without review under an exemption (last registry refresh). */
  readonly exemptedPaths: readonly string[];
  /** Whether the LLM judge can run, and where its endpoint comes from. The API key is never exposed. */
  readonly judge: { readonly configured: boolean; readonly source: 'env' | 'panel' | 'none'; readonly sharedBy?: readonly ['skills', 'mcp', 'code-mode'] };
  readonly updatedAt: number | null;
  readonly updatedBy: string | null;
}

/** Skill-scan rules, judge criteria and exemptions edited from the Dockwatch panel. */
export interface ScanPolicyWebPort {
  get(): Promise<ScanPolicyView>;
  /** Validates the whole policy server-side; nothing is stored unless it is valid. */
  save(input: unknown, actor: string): Promise<{ ok: true } | { ok: false; errors: readonly string[] }>;
  /** Back to the shipped rules, no exemptions, judge off. */
  reset(actor: string): Promise<void>;
}

type PolicySetting = {
  readonly updatedAt: number | null;
  readonly updatedBy: string | null;
};

type JudgeCriteria = ScanPolicyShape['judge']['criteria'];
type GuardEffect = 'review' | 'weight';
type GuardOverride = { readonly enabled?: boolean; readonly severity?: GuardEffect; readonly weight?: number };

export interface McpGuardPolicyView extends PolicySetting {
  readonly policy: {
    readonly version?: 1;
    readonly builtins?: Readonly<Record<string, GuardOverride>>;
    readonly custom?: ReadonlyArray<{
      readonly id: string; readonly description: string; readonly pattern: string; readonly flags: string;
      readonly scope: 'any' | 'name' | 'description' | 'schema'; readonly category: string;
      readonly effect: GuardEffect; readonly weight?: number; readonly enabled: boolean;
    }>;
    readonly scoring?: {
      readonly reviewThreshold?: number;
      readonly weights?: Readonly<Record<string, number>>;
      readonly categoryCaps?: Readonly<Record<string, number>>;
    };
    readonly judge?: {
      readonly enabled: boolean; readonly required: boolean; readonly criteria: JudgeCriteria;
      readonly maxChars?: number; readonly cacheTtlMs?: number;
    };
  };
  readonly builtins: ReadonlyArray<{
    readonly id: string; readonly category: string; readonly enabled: boolean;
    readonly severity: GuardEffect; readonly weight: number;
    readonly patterns?: ReadonlyArray<{
      readonly id: string; readonly enabled: boolean; readonly pattern: string; readonly flags: string;
    }>;
  }>;
  readonly limits: Readonly<Record<string, number>>;
}

export interface CodeModePolicyView extends PolicySetting {
  readonly policy: {
    readonly version: 1;
    readonly mode?: 'off' | 'observe' | 'enforce';
    readonly model?: string; readonly scriptPrompt?: string; readonly tracePrompt?: string;
    readonly criteria?: JudgeCriteria;
    readonly timeoutMs?: number; readonly maxScriptChars?: number; readonly maxStaticCalls?: number;
  };
  readonly limits: Readonly<Record<string, number>>;
}

export type PolicyWebPort<View extends PolicySetting> = Pick<ScanPolicyWebPort, 'save'> & {
  get(): Promise<View>;
};

export interface DockwatchPolicyPorts {
  readonly mcp: PolicyWebPort<McpGuardPolicyView>;
  readonly codeMode: PolicyWebPort<CodeModePolicyView>;
}

/** Dockwatch enforcement mode for a custom source (ADR 0018). */
export type SourceModeView = 'audit' | 'review' | 'block';

/** One custom Dockwatch source as the admin UI needs it. */
export interface CustomSourceSummary {
  id: string;
  name: string;
  description?: string;
  activeVersion: number | null;
  latestVersion: number;
  mode: SourceModeView;
  updatedAt: number;
  snapshot?: { fetchedAt: number | null; indicators: number; stale: boolean };
  /** Set for a source that ships with the gateway and has a card with a switch of its own. */
  featured?: FeaturedSourceInfo;
}

/** What the card of a source says that ships with the gateway. */
export interface FeaturedSourceInfo {
  /** What the list holds and what the gateway looks up in it. */
  about: string;
  /** Who is behind the list, and what switching it on does. */
  note: string;
  homepage: string;
  /** What the skills of this replica mention that is on the list. Null: not compared yet. Absent: skills are not scanned here. */
  mentions?: readonly { skill: string; value: string; label: string }[] | null;
}

/** Full detail for editing one source, including the saved definition. */
export interface CustomSourceDetail extends CustomSourceSummary {
  versions: { version: number; author: string; createdAt: number }[];
  /** The version that `definition` belongs to. */
  definitionVersion: number;
  definition: unknown;
}

/** Structural port for custom Dockwatch sources (admin layer must not import the service). */
export interface CustomSourcesPort {
  /** False when the gateway does not fetch active sources. */
  readonly polling?: boolean;
  list(): Promise<readonly CustomSourceSummary[]>;
  /** Without a version: the active one, or the newest while the source is off. */
  get(id: string, version?: number): Promise<CustomSourceDetail | undefined>;
  save(
    definition: unknown,
    actor: string,
  ): Promise<{ ok: true; id: string; version: number } | { ok: false; errors: readonly string[] }>;
  activate(id: string, version: number, actor: string): Promise<boolean>;
  deactivate(id: string, actor: string): Promise<void>;
  /** Switches a featured source on or off. False for any other source. */
  setFeatured(id: string, enabled: boolean, actor: string): Promise<boolean>;
  setMode(id: string, mode: SourceModeView, actor: string): Promise<boolean>;
  test(definition: unknown): Promise<
    | { ok: true; indicators: number; labels: Record<string, number>; sample: { kind: string; label: string }[] }
    /** `details`: what is wrong in the definition. `reason`: why the fetch failed, only for a person in the admin UI. */
    | { ok: false; error: string; details?: readonly string[]; reason?: string }
  >;
  /** Runs the processor/classifier over a pasted sample; no network. Never throws. */
  dryRun(input: unknown): Promise<DryRunResultView>;
  template(): unknown;
}

/** Mirrors dockwatch-sources/dry-run.ts DryRunResult (admin layer keeps its own view types). */
export type DryRunResultView =
  | {
      readonly ok: true;
      readonly rows: ReadonlyArray<{
        readonly index: number;
        readonly outcome: string;
        readonly emitted: ReadonlyArray<{ readonly kind: string; readonly value: string; readonly label: string }>;
        readonly drops: readonly string[];
        readonly coerced: number;
      }>;
      readonly totals: { readonly rows: number; readonly emitted: number; readonly dropped: number; readonly failed: number };
      readonly truncated: boolean;
    }
  | { readonly ok: false; readonly error: string };

/** Structural MCP-guard review port (admin layer must not import mcp-guard). */
export interface McpReviewWebPort {
  listPending(): Promise<ReadonlyArray<{
    readonly subjectKey: string;
    readonly subjectDigest: string;
    readonly findingsDigest: string;
    readonly findingsJson: string | null;
    readonly createdAt: number;
  }>>;
  decide(input: {
    readonly subjectKey: string;
    readonly subjectDigest: string;
    readonly findingsDigest: string;
    readonly status: 'approved' | 'rejected';
    readonly by: string;
  }): Promise<{ readonly outcome: 'requested' | 'already-decided' | 'stale' | 'not-found'; readonly approvalId?: string }>;
}

export interface WebUiOptions {
  /** Subjects held for operator review (Dockwatch → Awaiting approval). */
  mcpReviews?: McpReviewWebPort;
  /** Which tools change something, and what came after text from outside (ADR 0024). */
  outsideText?: OutsideTextPort;
  /** Runtime feature toggles (Config → Features). */
  featureToggles?: FeatureTogglesPort;
  /** Write-only operator secrets (Config → API keys). */
  featureSecrets?: FeatureSecretsPort;
  /** Skill-scan policy editor (Dockwatch → Skill scanning). */
  scanPolicy?: ScanPolicyWebPort;
  dockwatchPolicies?: DockwatchPolicyPorts;
  /** Custom Dockwatch sources; absent when the store is not wired. */
  dockwatchSources?: CustomSourcesPort;
  /** Dockwatch feed health; absent when no feeds are configured. */
  dockwatch?: DockwatchWebPort;
  expectedToken: string;
  /** Name of the variable that holds `expectedToken`, for the sign-in page. */
  tokenEnv: string;
  /** All accepted admin tokens (legacy + named). Defaults to just `expectedToken`. */
  tokens?: AdminTokenSet;
  /** Shared secret injected by Caddy after Authelia validates. Enables SSO auto-login. */
  autheliaBypassSecret?: string;
  /** How long a browser stays signed in (`server.admin_session_hours`). Defaults to 8. */
  sessionHours?: number;
  /** Called when a request needs current snapshot data — supplied by server.ts. */
  snapshot: () => Promise<{
    policies: Array<{
      tool: string;
      driver?: 'mcp_proxy' | 'http' | 'cli' | 'cli_passthrough';
      source?: 'file' | 'runtime';
      description?: string;
      file_policy: unknown;
      override: unknown;
      effective: unknown;
    }>;
    recent_denies: Array<{ ts: number; tool: string; rule?: string }>;
    metrics: Array<{
      tool: string;
      total: number;
      allow: number;
      deny: number;
      calls_in_window?: number;
      calls_in_window_complete?: boolean;
      buckets_24h?: number[];
    }>;
  }>;
  detail: (tool: string, profile?: string) => Promise<{
    /** What the tool does, from its config `description`. */
    description?: string;
    /** Whether the tool takes an argv, so `cli` rules can apply to it. */
    takes_argv: boolean;
    profiles: string[];
    profile: string | null;
    profile_override: unknown;
    view: {
      profile_overrides: string[];
      tool: string;
      file_policy: unknown;
      override: unknown;
      effective: unknown;
    };
    metric: {
      total: number;
      allow: number;
      deny: number;
      rule_denies: Record<string, number>;
      buckets_1h: number[];
    } | null;
    recent: Array<{ ts: number; tool: string; decision: 'allow' | 'deny' | 'approval'; rule?: string; argv_len?: number }>;
  } | null>;
  auditList: (limit: number, tool?: string) => Promise<AuditEntry[]>;
  metricsList: () => Promise<
    Array<{ tool: string; total: number; allow: number; deny: number; rule_denies: Record<string, number>; last_ts: number | null; buckets_24h?: number[] }>
  >;
  /** Aggregated hourly call history (oldest first, last bucket in progress);
   *  null/absent when it is not reliable, so the UI keeps saying "unavailable". */
  metricsHourly?: () => { buckets: number[]; startTs: number; lastInProgress: boolean } | null;
  /** Optional read-only skills catalog summary for the config page. */
  skillsStatus?: () => SkillsStatus | Promise<SkillsStatus>;
  /** Full skills catalog for the Skills page; absent when skills are not wired. */
  skillsCatalog?: () => SkillsCatalog | Promise<SkillsCatalog>;
  /** Per-skill read counts for the Overview and Skills pages; absent when skills are not wired. */
  skillUsage?: SkillUsagePort;
  /** Discovery-hint links per skill (ADR 0019); absent when skills are not wired. */
  skillLinks?: SkillLinksPort;
  /** Rescans the skills source on this pod (the composition root calls the registry). */
  refreshSkills?: () => Promise<SkillsRefreshResult>;
  /** Skill bundle upload; omitted (route 404, form hidden) when disabled. */
  skillsUpload?: SkillsUploadPort;
  /** Read-only contents viewer; omitted (routes 404, panel hidden) when skills are not wired. */
  skillsContents?: SkillsContentsPort;
  /** Withdraw a served skill (recoverable); omitted (route 404, button hidden) when disabled. */
  skillsWithdraw?: SkillsWithdrawPort;
  /** Announces a rescan to sibling replicas (Postgres only). */
  invalidation?: InvalidationPublisher;
  /** Pending agent-proposed runtime tool drafts shown on /admin/tools. */
  pendingToolProposals?: () => Promise<readonly ToolProposalView[]>;
  grantsEnabled?: boolean;
  approvalsList?: (status?: string) => Promise<
    Array<{
      id: string;
      tool: string;
      argv: string[];
      rule: string;
      matched: string | null;
      status: 'pending' | 'approved' | 'rejected' | 'expired' | 'reserved' | 'consumed' | 'failed';
      requested_at: number;
      expires_at: number;
      profile: string | null;
      cwd: string | null;
      approval_context?: string | null;
      level?: 'weak' | 'strong';
      consent_method?: string | null;
      skill_review?: SkillReviewView | null;
    }>
  >;
  approvalDetail?: (id: string) => Promise<
    | {
        id: string;
        tool: string;
        argv: string[];
        rule: string;
        matched: string | null;
        status: 'pending' | 'approved' | 'rejected' | 'expired' | 'reserved' | 'consumed' | 'failed';
        requested_at: number;
        expires_at: number;
        approved_at: number | null;
        approved_by: string | null;
        consumed_at: number | null;
        profile: string | null;
        cwd: string | null;
      approval_context?: string | null;
      level?: 'weak' | 'strong';
      consent_method?: string | null;
      skill_review?: SkillReviewView | null;
      }
    | null
  >;
}
