import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgDb } from '../../../src/services/database/adapters/postgres/db.js';
import { createRuntimeSettingsStore } from '../../../src/services/database/adapters/runtime-settings-store.js';
import { createIsolatedSchema, PG_SKIP_REASON, TEST_PG_DSN, type IsolatedSchema } from '../../helpers/pg-test.js';

describe.skipIf(!TEST_PG_DSN)(`runtime settings store (postgres) ${TEST_PG_DSN ? '' : PG_SKIP_REASON}`, () => {
  let schema: IsolatedSchema;
  let a: PgDb;
  let b: PgDb;
  beforeAll(async () => {
    schema = await createIsolatedSchema(TEST_PG_DSN as string);
    a = new PgDb(schema.dsn);
    b = new PgDb(schema.dsn);
    await a.ensureSchema();
  });
  afterAll(async () => { await a?.close(); await b?.close(); await schema?.drop(); });

  it('a write on one replica is visible on another, and upserts', async () => {
    await createRuntimeSettingsStore(a).set('dockwatch.enforcement', 'off', 'alice', 5);
    const rb = createRuntimeSettingsStore(b);
    expect(await rb.get('dockwatch.enforcement')).toEqual({ key: 'dockwatch.enforcement', value: 'off', updatedAt: 5, updatedBy: 'alice' });
    await rb.set('dockwatch.enforcement', 'on', 'bob', 6);
    expect((await createRuntimeSettingsStore(a).get('dockwatch.enforcement'))?.value).toBe('on');
  });
});
