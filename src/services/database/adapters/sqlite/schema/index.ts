import { MCP_JUDGE_CACHE_SCHEMA } from '../../mcp-judge-cache.js';
// Everything that brings a SQLite file to the current schema. The order is
// the historical order of SplicedockStore.open; each migration keeps its own
// transaction semantics. Postgres uses postgres/schema.ts instead.
import type { SqlDb } from '../../../base.js';
import { migrateStandingGrants } from '../../migrations/grants/standing.js';
import { migratePushSubscriptions } from '../../migrations/push/subscriptions.js';
import { migrateProfileCatalog } from '../../migrations/profiles/catalog.js';
import { migrateProfileTokenLifecycle } from '../../migrations/profiles/tokens/lifecycle.js';
import { migrateProfileTokenAgent } from '../../migrations/profiles/tokens/agent.js';
import { SCHEMA, migrateApprovalBinding, migrateMetricsHourlyAnchor, migrateMetricsMinuteAnchor } from './core.js';
import { migrateApprovalConsent } from './consent.js';
import { migrateApprovalBroker } from './broker.js';
import { migrateBreakerState } from './breaker.js';
import { migrateSkillReviews } from './skill-reviews.js';
import { migrateSkillUsage } from './skill-usage.js';
import { migrateMcpGuard } from './mcp-guard.js';
import { migrateDockwatch } from './dockwatch.js';
import { migrateDockwatchSources } from './dockwatch-sources.js';
import { migrateToolProposals } from './tool-proposals.js';
import { migrateRuntimeSettings } from './runtime-settings.js';
import { migrateAuditEvents } from './audit-events.js';

export async function migrateSqlite(db: SqlDb): Promise<void> {
  await db.exec(SCHEMA);
  await migrateApprovalBinding(db);
  await migrateMetricsHourlyAnchor(db);
  await migrateMetricsMinuteAnchor(db);
  await migrateProfileTokenLifecycle(db);
  await migrateProfileTokenAgent(db);
  await migrateApprovalConsent(db);
  await migrateApprovalBroker(db);
  await migrateStandingGrants(db);
  await migratePushSubscriptions(db);
  await migrateProfileCatalog(db);
  await migrateBreakerState(db);
  await migrateSkillReviews(db);
  await migrateSkillUsage(db);
  await migrateMcpGuard(db);
  await migrateDockwatch(db);
  await migrateDockwatchSources(db);
  await migrateToolProposals(db);
  await migrateRuntimeSettings(db);
  await migrateAuditEvents(db);
  await db.exec(MCP_JUDGE_CACHE_SCHEMA);
  // System 1 shadow mode was removed in 7.2.0; drop its log table.
  await db.exec('DROP TABLE IF EXISTS s1_shadow_log');
}
