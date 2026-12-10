// Metrics and audit lines for the skills scanner and review flow.
//
// Audit is structured stdout (picked up by Loki), like the rest of the gateway.
// Lines carry the skill path, digest and rule ids, never file content or
// findings excerpts. Metric labels are a fixed event enum, never a skill name.

import { logger } from '../../common/logger.js';
import type { SkillScanOutcome } from './registry.js';

export type SkillEvent = 'scan_blocked' | 'scan_pending_review' | 'review_approved' | 'review_rejected';

export interface SkillReviewDecisionInfo {
  path: string;
  digest: string;
  decision: 'approved' | 'rejected';
  by: string | null;
}

export interface SkillEventsSink {
  skillEvents: { inc(labels: { event: SkillEvent }): void };
}

export interface SkillObserver {
  onScanOutcome(event: SkillScanOutcome): void;
  onReviewDecision(info: SkillReviewDecisionInfo): void;
}

export function createSkillObserver(metrics: SkillEventsSink): SkillObserver {
  return {
    onScanOutcome(event) {
      metrics.skillEvents.inc({ event: event.outcome === 'blocked' ? 'scan_blocked' : 'scan_pending_review' });
      logger.info('skill scan outcome', {
        skill_path: event.path,
        digest: event.digest,
        outcome: event.outcome,
        rule_ids: [...event.ruleIds],
      });
    },
    onReviewDecision(info) {
      metrics.skillEvents.inc({ event: info.decision === 'approved' ? 'review_approved' : 'review_rejected' });
      logger.info('skill review decision', {
        skill_path: info.path,
        digest: info.digest,
        decision: info.decision,
        decided_by: info.by,
      });
    },
  };
}
