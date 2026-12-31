// What happens after text from outside (ADR 0024): which tools of a server change something, the calls that come after such a text,
// and what the admin UI shows and changes of both.

import type { McpProxyToolConfig } from './config/types.js';
import type { ChangeReader } from './contracts/outbound/change-reader.js';
import type { MetricsPort } from './contracts/outbound/metrics.js';
import { quietly } from './common/quiet-warnings.js';
import type { OutsideTextCount, OutsideTextPort } from './services/admin/adapters/fastify/routes/outside-text.js';
import { createOutsideTextStore } from './services/database/adapters/outside-text-store.js';
import type { SqlDb } from './services/database/base.js';
import { createChangeLock, dayOf, type ChangeLock } from './services/mcp-guard/change-lock.js';
import { guardOn } from './services/mcp-guard/guard-switch.js';
import type { ReviewDecisionInput } from './services/mcp-guard/review.js';
import { createServerTools, isContradiction, summaryOf, type ServerTools } from './services/mcp-guard/server-tools.js';

export interface OutsideTextDeps {
  readonly db: SqlDb;
  /** The servers that the gateway has now. */
  readonly servers: () => readonly McpProxyToolConfig[];
  readonly enabled: boolean | (() => Promise<boolean>);
  /** Whether a change waits for a person after such a text. If not, it is only counted. */
  readonly holds: () => Promise<boolean>;
  readonly ttlMs: number;
  readonly reader?: ChangeReader;
  readonly metrics: Pick<MetricsPort, 'changesAfterOutsideText'>;
  readonly log: {
    info(message: string, fields?: Record<string, unknown>): void;
    warn(message: string, fields?: Record<string, unknown>): void;
  };
  readonly now?: () => number;
}

export interface OutsideText {
  readonly lock: ChangeLock;
  readonly observe: ServerTools['observe'];
  /** Whoever approves a server has seen what the review says about its tools. */
  decided(decision: ReviewDecisionInput): Promise<void>;
  /** For the request to approve a server. Empty if nothing is known about this version. */
  aboutTools(subjectKey: string, subjectDigest: string): Promise<string>;
  readonly port: OutsideTextPort;
}

const PREFIX = 'mcp_proxy:';

export function createOutsideText({ db, servers, enabled, holds, ttlMs, reader, metrics, log, now = Date.now }: OutsideTextDeps): OutsideText {
  const repo = createOutsideTextStore(db);
  const warn = quietly((message, fields) => log.warn(message, fields), now);
  const tools = createServerTools({
    repo, reader, now,
    onUnread: reason => warn('mcp guard could not look at tools', { reason, effect: 'each new one counts as a tool that changes something' }),
  });
  const lock = createChangeLock({
    repo, enabled, holds, ttlMs, now,
    onChange: ({ tool, source, kind, profile }) => {
      metrics.changesAfterOutsideText.inc({ source, kind });
      log.info('mcp guard saw a change after text from outside', { tool, source, kind, profile });
    },
    onUnavailable: reason => warn('mcp guard could not tell what comes after text from outside', { reason, effect: 'while changes are held, each of them waits' }),
  });
  const configured = (): ReadonlyMap<string, McpProxyToolConfig> => new Map(servers().map(server => [PREFIX + server.name, server]));

  const port: OutsideTextPort = {
    mode: async () => (!(await guardOn(enabled)) ? 'off' : (await holds()) ? 'holding' : 'counting'),
    async servers() {
      const known = configured();
      return (await tools.list()).flatMap(server => {
        const config = known.get(server.subjectKey);
        if (config === undefined) return [];
        return [{
          name: config.name, subjectKey: server.subjectKey, subjectDigest: server.subjectDigest, updatedAt: server.updatedAt, updatedBy: server.updatedBy,
          outsideText: config.outside_text ?? server.outsideText, configured: config.outside_text !== undefined,
          tools: server.tools.map(tool => ({
            name: tool.name, changes: tool.changes, approved: tool.approved, contradicts: isContradiction(tool),
            ...(tool.chance === undefined ? {} : { chance: tool.chance }), ...(tool.says === undefined ? {} : { says: tool.says }),
          })),
        }];
      });
    },
    async counts(days) {
      const sums = new Map<string, OutsideTextCount>();
      for (const { source, tool, kind, calls } of await repo.counts(dayOf(now()) - days + 1)) {
        const key = JSON.stringify([source, tool, kind]);
        sums.set(key, { source, tool, kind, calls: calls + (sums.get(key)?.calls ?? 0) });
      }
      return [...sums.values()].sort((a, b) => b.calls - a.calls);
    },
    answer: async answers => (configured().has(answers.subjectKey) ? await tools.answer(answers) : 'not-found'),
  };

  return {
    lock, port,
    observe: tools.observe,
    async decided({ subjectKey, subjectDigest, status, by }) {
      if (status !== 'approved') return;
      try { await tools.approve(subjectKey, subjectDigest, by); } catch (error) {
        log.warn('mcp guard could not keep what was approved about the tools of a server', { subject: subjectKey, error: error instanceof Error ? error.message : 'unknown' });
      }
    },
    async aboutTools(subjectKey, subjectDigest) {
      const server = await tools.get(subjectKey);
      if (server?.subjectDigest !== subjectDigest) return '';
      return summaryOf({ ...server, outsideText: configured().get(subjectKey)?.outside_text ?? server.outsideText });
    },
  };
}
