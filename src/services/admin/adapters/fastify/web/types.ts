// Shared type definitions for the admin WebUI.

import type { AdminTokenSet } from '../auth.js';
import type { AuditEntry } from '../../../../audit/base.js';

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

export interface WebUiOptions {
  expectedToken: string;
  /** All accepted admin tokens (legacy + named). Defaults to just `expectedToken`. */
  tokens?: AdminTokenSet;
  /** Shared secret injected by Caddy after Authelia validates. Enables SSO auto-login. */
  autheliaBypassSecret?: string;
  /** Called when a request needs current snapshot data — supplied by server.ts. */
  snapshot: () => Promise<{
    policies: Array<{
      tool: string;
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
      cwd: string | null;
      approval_context?: string | null;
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
        cwd: string | null;
      approval_context?: string | null;
      consent_method?: string | null;
      skill_review?: SkillReviewView | null;
      }
    | null
  >;
}
