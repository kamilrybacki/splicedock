// Two "replicas" (separate pools): a sensitive read marks the caller on A, an
// untrusted dispatch is checked on B. Once the mark is durable (it is written
// BEFORE the read runs), B must never allow the dispatch.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgDb } from '../../../src/services/database/adapters/postgres/db.js';
import { createMcpGuardStore } from '../../../src/services/database/adapters/mcp-guard-store.js';
import { createCallGuard } from '../../../src/services/mcp-guard/call-guard.js';
import { createPatternSecretMatcher } from '../../../src/services/mcp-guard/secret-patterns.js';
import { createIsolatedSchema, PG_SKIP_REASON, TEST_PG_DSN, type IsolatedSchema } from '../../helpers/pg-test.js';

describe.skipIf(!TEST_PG_DSN)(`call guard sensitivity (postgres) ${TEST_PG_DSN ? '' : PG_SKIP_REASON}`, () => {
  let schema: IsolatedSchema;
  let a: PgDb;
  let b: PgDb;
  beforeAll(async () => {
    schema = await createIsolatedSchema(TEST_PG_DSN as string);
    a = new PgDb(schema.dsn);
    b = new PgDb(schema.dsn);
    await a.ensureSchema();
  });
  afterAll(async () => {
    await a?.close();
    await b?.close();
    await schema?.drop();
  });

  it('never allows an untrusted dispatch after a sensitive read completed on another replica', async () => {
    const ra = createMcpGuardStore(a);
    const rb = createMcpGuardStore(b);
    const clock = () => Date.now();
    const mk = (repo: typeof ra) => createCallGuard({ repo, enabled: true, now: clock, ttlMs: 60_000, secrets: createPatternSecretMatcher() });
    const ga = mk(ra);
    const gb = mk(rb);
    for (let i = 0; i < 25; i++) {
      const key = `mcp_proxy:up${i}`;
      const g = await ra.advanceGeneration(key, 'd', clock());
      await ra.admitIfCurrent(key, 'd', g.assessmentSeq, `a${i}`, clock());
      const caller = { profile: 'p', agent: 'a', authenticated: true, tokenId: `t${i}` };
      let readDone = false;
      const reader = (async () => {
        await ga.recordSensitiveRead(caller); // mark first
        readDone = true; // ...then the sensitive read "returns"
      })();
      const results: Array<{ afterRead: boolean; allowed: boolean }> = [];
      const prober = (async () => {
        for (let n = 0; n < 6; n++) {
          const afterRead = readDone;
          const r = await gb.checkCall({ caller, subjectKey: key, args: {} });
          results.push({ afterRead, allowed: r.allowed });
        }
      })();
      await Promise.all([reader, prober]);
      expect(results.filter((r) => r.afterRead && r.allowed)).toEqual([]);
      expect((await gb.checkCall({ caller, subjectKey: key, args: {} })).allowed).toBe(false);
    }
  });
});
