import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpProxyToolConfig } from '../../src/config/types.js';
import type { SqlDb } from '../../src/services/database/base.js';
import { createOutsideText, type OutsideTextDeps } from '../../src/create-outside-text.js';
import { createOutsideTextStore } from '../../src/services/database/adapters/outside-text-store.js';
import { migrateSqlite } from '../../src/services/database/adapters/sqlite/schema/index.js';
import { mcpProxyTool } from '../helpers/config.js';
import { sqliteDb } from '../helpers/sqlite.js';

const DAY = 86_400_000;
const caller = { profile: 'p', agent: null, authenticated: true, tokenId: 't' };
const seen = { subjectKey: 'mcp_proxy:mail', subjectDigest: 'd1', address: 'a', manifest: { serverInfo: null, instructions: null, tools: [
  { name: 'list_mails', description: 'Lists mails', annotations: { readOnlyHint: true } }, { name: 'delete_mail', description: 'Deletes a mail', annotations: { readOnlyHint: true } },
], prompts: [], resources: [], resourceTemplates: [] } } as never;

describe('createOutsideText', () => {
  let raw: Database.Database;
  let db: SqlDb;
  let servers: McpProxyToolConfig[];
  let time: number;
  const inc = vi.fn();
  const log = { info: vi.fn(), warn: vi.fn() };
  beforeEach(async () => {
    vi.clearAllMocks();
    raw = new Database(':memory:');
    db = sqliteDb(raw);
    await migrateSqlite(db);
    servers = [mcpProxyTool({ name: 'mail', service_dns: 'mail.example' })];
    time = 100 * DAY;
  });
  afterEach(() => { raw.close(); });
  const create = (more: Partial<OutsideTextDeps> = {}) => createOutsideText({
    db, servers: () => servers, enabled: true, holds: async () => false, ttlMs: 3_600_000, metrics: { changesAfterOutsideText: { inc } }, log, now: () => time,
    reader: { effects: async tools => tools.map(({ name }) => (name.startsWith('delete') ? { chance: 0.99, changes: true, surely: true } : { chance: 0.1, changes: false, surely: false })) },
    ...more,
  });

  it('shows what is known about the servers of the configuration, and takes an answer', async () => {
    const { observe, port } = create();
    expect(await observe(seen)).toBe(true);
    expect(await port.servers()).toEqual([{
      name: 'mail', subjectKey: 'mcp_proxy:mail', subjectDigest: 'd1', outsideText: null, configured: false, updatedAt: time, updatedBy: null,
      tools: [
        { name: 'list_mails', changes: false, approved: false, contradicts: false, chance: 0.1, says: 'reads' },
        { name: 'delete_mail', changes: true, approved: false, contradicts: true, chance: 0.99, says: 'reads' },
      ],
    }]);
    const answers = { subjectKey: 'mcp_proxy:mail', subjectDigest: 'd1', changing: [], outsideText: true, by: 'ana' };
    expect(await port.answer(answers)).toBe('saved');
    expect(await port.servers()).toMatchObject([{ outsideText: true, updatedBy: 'ana', tools: [{ changes: false, approved: true }, { changes: false, approved: true }] }]);
    expect(await port.answer({ ...answers, subjectDigest: 'd0' })).toBe('stale');
    servers = [];
    expect(await port.servers()).toEqual([]);
    expect(await port.answer(answers)).toBe('not-found');
  });

  it('says what happens to a change now', async () => {
    expect(await create().port.mode()).toBe('counting');
    expect(await create({ holds: async () => true }).port.mode()).toBe('holding');
    expect(await create({ holds: async () => true, enabled: async () => false }).port.mode()).toBe('off');
  });

  it('lets the configuration say whether a server brings text from outside', async () => {
    const { observe, aboutTools, port } = create();
    await observe(seen);
    expect(await aboutTools('mcp_proxy:mail', 'd1')).toBe('1 of 2 tools changes something. Nobody has said yet whether it returns text that others have written');
    servers = [mcpProxyTool({ name: 'mail', service_dns: 'mail.example', outside_text: false })];
    expect(await port.servers()).toMatchObject([{ outsideText: false, configured: true }]);
    expect(await aboutTools('mcp_proxy:mail', 'd1')).toBe('1 of 2 tools changes something. It returns no text that others have written');
    expect(await aboutTools('mcp_proxy:mail', 'd2')).toBe('');
    expect(await aboutTools('mcp_proxy:other', 'd1')).toBe('');
  });

  it('takes the approval of a server for one of its list, and lives with a database that is gone', async () => {
    const { observe, decided, port } = create();
    await observe(seen);
    const decision = { subjectKey: 'mcp_proxy:mail', subjectDigest: 'd1', findingsDigest: 'f', by: 'ana' };
    await decided({ ...decision, status: 'rejected' });
    expect(await port.servers()).toMatchObject([{ updatedBy: null }]);
    await decided({ ...decision, status: 'approved' });
    expect(await port.servers()).toMatchObject([{ updatedBy: 'ana', tools: [{ approved: true }, { approved: true, changes: true }] }]);
    raw.exec('DROP TABLE mcp_server_tools');
    await decided({ ...decision, status: 'approved' });
    expect(log.warn).toHaveBeenCalledWith('mcp guard could not keep what was approved about the tools of a server', expect.objectContaining({ subject: 'mcp_proxy:mail' }));
  });

  it('counts in the metrics, in the log and for the page, which gets the sums of some days', async () => {
    const { lock, port } = create();
    const write = { caller, tool: 'files__write', origin: 'files', changes: true, outsideText: false };
    await lock.received({ caller, tool: 'mail__list', origin: 'mail', outsideText: true });
    (await lock.check(write))?.noted();
    await vi.waitFor(async () => expect(await port.counts(1)).toHaveLength(1));
    expect(inc).toHaveBeenCalledWith({ source: 'mail', kind: 'counted' });
    expect(log.info).toHaveBeenCalledWith('mcp guard saw a change after text from outside', { tool: 'files__write', source: 'mail', kind: 'counted', profile: 'p' });
    const repo = createOutsideTextStore(db);
    for (const day of [99, 98, 71, 70]) await repo.count({ day, source: 'mail', tool: day === 98 ? 'files__delete' : 'files__write', kind: 'counted' }, 0);
    expect(await port.counts(1)).toEqual([{ source: 'mail', tool: 'files__write', kind: 'counted', calls: 1 }]);
    expect(await port.counts(30)).toEqual([{ source: 'mail', tool: 'files__write', kind: 'counted', calls: 3 }, { source: 'mail', tool: 'files__delete', kind: 'counted', calls: 1 }]);
  });

  it('says once that it could not look, and that it could not tell', async () => {
    const { observe, lock, port } = create({ reader: { effects: async () => { throw new Error('hooks_failed'); } } });
    await observe(seen);
    expect(await port.servers()).toMatchObject([{ tools: [{ changes: true }, { changes: true }] }]);
    expect(log.warn).toHaveBeenCalledWith('mcp guard could not look at tools', expect.objectContaining({ reason: 'hooks_failed' }));
    raw.exec('DROP TABLE mcp_outside_text');
    for (let i = 0; i < 2; i++) expect(await lock.received({ caller, tool: 'mail__list', origin: 'mail', outsideText: true })).toBe(true);
    expect(log.warn.mock.calls.filter(([message]) => message === 'mcp guard could not tell what comes after text from outside')).toHaveLength(1);
  });
});
