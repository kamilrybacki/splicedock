import type { McpJudgeCache } from '../../../contracts/outbound/mcp-judge-cache.js';
import type { SqlDb } from '../base.js';

export const MCP_JUDGE_CACHE_SCHEMA = `
CREATE TABLE IF NOT EXISTS mcp_judge_cache (
  key TEXT PRIMARY KEY, owner TEXT NOT NULL, value_json TEXT, expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_judge_cache_expiry ON mcp_judge_cache(expires_at);
`;

export function createMcpJudgeCache(db: SqlDb): McpJudgeCache {
  return {
    async claim(key, owner, now, expiresAt) {
      // Expired verdicts and abandoned leases can be removed by any replica.
      await db.prepare('DELETE FROM mcp_judge_cache WHERE expires_at <= ?').run(now);
      const result = await db.prepare(
        'INSERT INTO mcp_judge_cache (key, owner, expires_at) VALUES (?, ?, ?) ON CONFLICT (key) DO NOTHING',
      ).run(key, owner, expiresAt);
      return result.changes === 1;
    },
    async read(key, now) {
      const row = await db.prepare(
        'SELECT value_json FROM mcp_judge_cache WHERE key = ? AND expires_at > ?',
      ).get(key, now) as { value_json: string | null } | undefined;
      return row && { value: row.value_json };
    },
    async complete(key, owner, value, expiresAt) {
      const result = await db.prepare(
        'UPDATE mcp_judge_cache SET value_json = ?, expires_at = ? WHERE key = ? AND owner = ?',
      ).run(value, expiresAt, key, owner);
      return result.changes === 1;
    },
  };
}
