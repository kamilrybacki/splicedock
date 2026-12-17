import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteDb } from '../../helpers/sqlite.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { migrateDockwatchSources } from '../../../src/services/database/adapters/sqlite/schema/dockwatch-sources.js';
import { createDockwatchSourcesStore } from '../../../src/services/database/adapters/dockwatch-sources-store.js';
import { PgDb } from '../../../src/services/database/adapters/postgres/db.js';
import { migratePostgres } from '../../../src/services/database/adapters/postgres/schema.js';
import { createIsolatedSchema, PG_SKIP_REASON, TEST_PG_DSN, type IsolatedSchema } from '../../helpers/pg-test.js';
import type { DockwatchSourcesRepository } from '../../../src/contracts/outbound/dockwatch-sources.js';

interface Harness {
  readonly repo: DockwatchSourcesRepository;
  /** Re-runs the schema migration; must be safe to call repeatedly. */
  rerunMigration(): Promise<void>;
  close(): Promise<void>;
}

function defineSuite(label: string, make: () => Promise<Harness>): void {
  describe(label, () => {
    let h: Harness;
    beforeEach(async () => { h = await make(); });
    afterEach(async () => { await h.close(); });

    it('first save creates a state row in audit mode with no active version', async () => {
      const v = await h.repo.saveVersion('s1', '{"a":1}', 'alice', 100);
      expect(v).toBe(1);
      expect(await h.repo.getState('s1')).toEqual({ id: 's1', activeVersion: null, mode: 'audit', updatedAt: 100 });
    });

    it('versions increment from 1 and getVersion returns the stored definition', async () => {
      expect(await h.repo.saveVersion('s1', '{"v":1}', 'alice', 10)).toBe(1);
      expect(await h.repo.saveVersion('s1', '{"v":2}', 'bob', 20)).toBe(2);
      expect(await h.repo.saveVersion('s1', '{"v":3}', 'bob', 30)).toBe(3);
      expect(await h.repo.getVersion('s1', 2)).toEqual({
        id: 's1', version: 2, definitionJson: '{"v":2}', createdAt: 20, createdBy: 'bob',
      });
      expect(await h.repo.getVersion('s1', 9)).toBeNull();
      expect(await h.repo.getVersion('absent', 1)).toBeNull();
    });

    it('listVersions returns newest first and honours the limit', async () => {
      for (let i = 1; i <= 4; i++) await h.repo.saveVersion('s1', `{"v":${i}}`, 'alice', i);
      expect((await h.repo.listVersions('s1', 2)).map((r) => r.version)).toEqual([4, 3]);
      expect((await h.repo.listVersions('s1', 10)).map((r) => r.version)).toEqual([4, 3, 2, 1]);
      expect(await h.repo.listVersions('absent', 10)).toEqual([]);
    });

    it('activate points at an existing version and never changes the mode', async () => {
      await h.repo.saveVersion('s1', '{"v":1}', 'alice', 1);
      await h.repo.saveVersion('s1', '{"v":2}', 'alice', 2);
      await h.repo.setMode('s1', 'block', 5);
      expect(await h.repo.activate('s1', 1, 10)).toBe(true);
      expect(await h.repo.getState('s1')).toEqual({ id: 's1', activeVersion: 1, mode: 'block', updatedAt: 10 });
    });

    it('activate of a missing version returns false and leaves the pointer unchanged', async () => {
      await h.repo.saveVersion('s1', '{"v":1}', 'alice', 1);
      expect(await h.repo.activate('s1', 5, 10)).toBe(false);
      expect((await h.repo.getState('s1'))?.activeVersion).toBeNull();
      expect(await h.repo.activate('absent', 1, 10)).toBe(false);
    });

    it('rolls back to an older version by activating it again', async () => {
      await h.repo.saveVersion('s1', '{"v":1}', 'alice', 1);
      await h.repo.saveVersion('s1', '{"v":2}', 'alice', 2);
      expect(await h.repo.activate('s1', 2, 3)).toBe(true);
      expect(await h.repo.activate('s1', 1, 4)).toBe(true);
      expect((await h.repo.getState('s1'))?.activeVersion).toBe(1);
    });

    it('deactivate clears the pointer but keeps the versions', async () => {
      await h.repo.saveVersion('s1', '{"v":1}', 'alice', 1);
      await h.repo.activate('s1', 1, 2);
      expect(await h.repo.deactivate('s1', 3)).toBe(true);
      expect((await h.repo.getState('s1'))?.activeVersion).toBeNull();
      expect(await h.repo.getVersion('s1', 1)).not.toBeNull();
      expect(await h.repo.deactivate('absent', 4)).toBe(false);
    });

    it('setMode changes the mode and rejects an unknown id', async () => {
      await h.repo.saveVersion('s1', '{"v":1}', 'alice', 1);
      expect(await h.repo.setMode('s1', 'review', 2)).toBe(true);
      expect((await h.repo.getState('s1'))?.mode).toBe('review');
      expect(await h.repo.setMode('absent', 'block', 3)).toBe(false);
    });

    it('listStates is ordered by id', async () => {
      await h.repo.saveVersion('b', '{}', 'alice', 1);
      await h.repo.saveVersion('a', '{}', 'alice', 2);
      expect((await h.repo.listStates()).map((s) => s.id)).toEqual(['a', 'b']);
    });

    it('concurrent saves of one id get two distinct versions', async () => {
      const [x, y] = await Promise.all([
        h.repo.saveVersion('c', '{"n":1}', 'alice', 1),
        h.repo.saveVersion('c', '{"n":2}', 'bob', 2),
      ]);
      expect(new Set([x, y]).size).toBe(2);
    });

    it('rejects a definition larger than 64 KiB and accepts exactly 64 KiB', async () => {
      await expect(h.repo.saveVersion('big', 'x'.repeat(65537), 'alice', 1)).rejects.toThrow();
      expect(await h.repo.saveVersion('ok', 'x'.repeat(65536), 'alice', 1)).toBe(1);
    });

    it('migration is idempotent and preserves data', async () => {
      await h.repo.saveVersion('m', '{"v":1}', 'alice', 1);
      await h.rerunMigration();
      await h.rerunMigration();
      expect((await h.repo.getVersion('m', 1))?.definitionJson).toBe('{"v":1}');
    });
  });
}

defineSuite('dockwatch sources store (sqlite)', async () => {
  const raw = new Database(':memory:');
  const db = sqliteDb(raw);
  await migrateSqlite(db);
  return {
    repo: createDockwatchSourcesStore(db),
    rerunMigration: () => migrateDockwatchSources(db),
    close: async () => { raw.close(); },
  };
});

describe.skipIf(!TEST_PG_DSN)(`dockwatch sources store (postgres) ${TEST_PG_DSN ? '' : PG_SKIP_REASON}`, () => {
  defineSuite('shared', async () => {
    const schema: IsolatedSchema = await createIsolatedSchema(TEST_PG_DSN as string);
    const db = new PgDb(schema.dsn);
    await db.ensureSchema();
    return {
      repo: createDockwatchSourcesStore(db),
      rerunMigration: () => migratePostgres(db),
      close: async () => { await db.close(); await schema.drop(); },
    };
  });

  it('two replicas racing a save get two distinct versions', async () => {
    const schema = await createIsolatedSchema(TEST_PG_DSN as string);
    const a = new PgDb(schema.dsn);
    const b = new PgDb(schema.dsn);
    try {
      await a.ensureSchema();
      const [x, y] = await Promise.all([
        createDockwatchSourcesStore(a).saveVersion('r', '{"n":1}', 'a', 1),
        createDockwatchSourcesStore(b).saveVersion('r', '{"n":2}', 'b', 2),
      ]);
      expect(new Set([x, y]).size).toBe(2);
    } finally {
      await a.close();
      await b.close();
      await schema.drop();
    }
  });
});
