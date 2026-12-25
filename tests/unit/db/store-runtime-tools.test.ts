import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import type { ToolConfig } from '../../../src/config/types.js';
import { startPglite } from '../../helpers/pglite-server.js';

const httpConfig: ToolConfig = {
  type: 'http',
  name: 'get_user',
  namespace: 'myapi',
  description: 'Get a user',
  method: 'GET',
  url: 'https://api.example.com/users/{id}',
  params: [{ name: 'id', in: 'path', required: true }],
  auth: { type: 'none' },
} as ToolConfig;

describe('SplicedockStore runtime_tools', () => {
  let store: SplicedockStore;

  beforeEach(async () => { store = await SplicedockStore.open(':memory:'); });
  afterEach(async () => { await store.close(); });

  it('starts empty', async () => {
    expect(await store.listRuntimeTools()).toEqual([]);
  });

  it('upserts and reads back a runtime tool', async () => {
    await store.upsertRuntimeTool('myapi__get_user', 'http', httpConfig, 'admin');
    const rows = await store.listRuntimeTools();
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('myapi__get_user');
    expect(rows[0].driver).toBe('http');
    expect(rows[0].created_by).toBe('admin');
    expect(rows[0].config).toEqual(httpConfig);
    expect(rows[0].created_at).toBeGreaterThan(0);
  });

  it('upsert on same id replaces config (no duplicate row)', async () => {
    await store.upsertRuntimeTool('myapi__get_user', 'http', httpConfig, 'admin');
    const updated = { ...httpConfig, description: 'Updated desc' } as ToolConfig;
    await store.upsertRuntimeTool('myapi__get_user', 'http', updated, 'admin2');
    const rows = await store.listRuntimeTools();
    expect(rows).toHaveLength(1);
    expect((rows[0].config as { description: string }).description).toBe('Updated desc');
    expect(rows[0].created_by).toBe('admin2');
  });

  it('deletes a runtime tool and reports whether a row was removed', async () => {
    await store.upsertRuntimeTool('myapi__get_user', 'http', httpConfig);
    expect(await store.deleteRuntimeTool('myapi__get_user')).toBe(true);
    expect(await store.listRuntimeTools()).toEqual([]);
    expect(await store.deleteRuntimeTool('myapi__get_user')).toBe(false);
  });

  it.each(['SQLite', 'PostgreSQL'])('keeps the row of the other kind when a tool and an MCP server have the same id (%s)', async (database) => {
    const pg = database === 'PostgreSQL' ? await startPglite() : undefined;
    const db = pg ? await SplicedockStore.open(pg.dsn) : store;
    const tool = { ...httpConfig, name: 'db', namespace: 'my' } as ToolConfig;
    const server = { type: 'mcp_proxy', name: 'my__db', service_dns: 'db.svc', port: 8000 } as ToolConfig;
    const drivers = async () => (await db.listRuntimeTools()).map(({ id, driver }) => [id, driver]);

    try {
      expect(await db.upsertRuntimeTool('my__db', 'http', tool)).toBe(true);
      expect(await db.upsertRuntimeTool('my__db', 'mcp_proxy', server)).toBe(false);
      expect(await db.deleteRuntimeTool('my__db', 'mcp_proxy')).toBe(false);
      expect(await drivers()).toEqual([['my__db', 'http']]);
      expect(await db.upsertRuntimeTool('my__db', 'cli', { ...tool, type: 'cli', command: 'ls' } as ToolConfig)).toBe(true);
      expect(await db.deleteRuntimeTool('my__db')).toBe(true);

      expect(await db.upsertRuntimeTool('my__db', 'mcp_proxy', server)).toBe(true);
      expect(await db.upsertRuntimeTool('my__db', 'http', tool)).toBe(false);
      expect(await db.deleteRuntimeTool('my__db')).toBe(false);
      expect(await drivers()).toEqual([['my__db', 'mcp_proxy']]);
      expect(await db.upsertRuntimeTool('my__db', 'mcp_proxy', server)).toBe(true);
      expect(await db.deleteRuntimeTool('my__db', 'mcp_proxy')).toBe(true);
    } finally {
      if (pg) { await db.close(); await pg.stop(); }
    }
  }, 60_000);

  it('skips malformed config rows instead of throwing', async () => {
    await store.upsertRuntimeTool('good__one', 'http', httpConfig);
    // Corrupt a row directly to simulate on-disk damage.
    // Bracket access reaches the private db for the test only.
    await store['db'].prepare('UPDATE runtime_tools SET config_json = ? WHERE id = ?').run('{not json', 'good__one');
    expect(await store.listRuntimeTools()).toEqual([]);
  });
});
