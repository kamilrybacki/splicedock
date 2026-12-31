import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KnownTool, OutsideTextRepository } from '../../../src/contracts/outbound/outside-text.js';
import { createOutsideTextStore } from '../../../src/services/database/adapters/outside-text-store.js';
import { migrateSqlite } from '../../../src/services/database/adapters/sqlite/schema/index.js';
import { createChangeLock, dayOf, type ChangeLockDeps, type GuardedCall } from '../../../src/services/mcp-guard/change-lock.js';
import { sqliteDb } from '../../helpers/sqlite.js';

const HOUR = 3_600_000;
const caller = { profile: 'p', agent: 'a', authenticated: true, tokenId: 't' };
const mail: GuardedCall = { caller, tool: 'mail__list', origin: 'mail', server: { subjectKey: 'mcp_proxy:mail', tool: 'list' } };
const write: GuardedCall = { caller, tool: 'files__write', origin: 'files', changes: true, outsideText: false };

describe('createChangeLock', () => {
  let raw: Database.Database;
  let repo: OutsideTextRepository;
  let time = 0;
  let isHeld = false;
  beforeEach(async () => {
    raw = new Database(':memory:');
    const db = sqliteDb(raw);
    await migrateSqlite(db);
    repo = createOutsideTextStore(db);
    time = 1_000 * HOUR;
    isHeld = false;
  });
  afterEach(() => { raw.close(); });
  const lock = (more: Partial<ChangeLockDeps> = {}) => createChangeLock({ repo, enabled: true, holds: async () => isHeld, ttlMs: HOUR, now: () => time, ...more });
  const server = async (tools: Partial<KnownTool>[], outsideText: boolean | null = null) => {
    expect(await repo.saveServer({ subjectKey: 'mcp_proxy:mail', subjectDigest: 'd', address: '', outsideText, updatedAt: 1, updatedBy: null, revision: 0, tools: tools.map(tool => ({ name: 'x', digest: '', changes: false, approved: false, ...tool })) })).toBe(true);
  };
  const counts = async () => (await repo.counts(0)).map(({ source, tool, kind, calls }) => `${tool} after ${source}: ${calls} ${kind}`);

  it('only counts at first, for an hour after the last text', async () => {
    const onChange = vi.fn();
    const l = lock({ onChange });
    expect(await l.check(write)).toBeNull();
    expect(await l.received(mail)).toBe(true);
    const after = await l.check(write);
    expect(after).toMatchObject({ source: 'mail', holds: false });
    expect(await counts()).toEqual([]); // a rule could still be in the way
    after?.noted();
    after?.noted();
    await vi.waitFor(async () => expect(await counts()).toEqual(['files__write after mail: 2 counted']));
    expect(onChange).toHaveBeenLastCalledWith({ tool: 'files__write', source: 'mail', kind: 'counted', profile: 'p' });
    expect(await l.check({ ...write, changes: false })).toBeNull();
    expect(await l.check({ ...write, caller: { ...caller, tokenId: 'other' } })).toBeNull();
    time += HOUR - 1;
    await l.received({ ...mail, origin: 'web', outsideText: true });
    time += HOUR - 1;
    expect(await l.check(write)).toMatchObject({ source: 'web' });
    time += 1;
    expect(await l.check(write)).toBeNull();
  });

  it('counts a call that is held once, however often the agent asks', async () => {
    isHeld = true;
    const l = lock();
    await l.received(mail);
    for (const request of ['r1', 'r1', 'r2']) {
      const after = await l.check(write);
      expect(after).toMatchObject({ source: 'mail', holds: true });
      after?.noted(request);
    }
    await vi.waitFor(async () => expect(await counts()).toEqual(['files__write after mail: 2 held']));
  });

  it('goes by what is known about the tool of a server, and by what is approved if it holds calls', async () => {
    await server([{ name: 'list' }, { name: 'read', approved: true }, { name: 'send', changes: true, approved: true }]);
    const l = lock();
    await l.received(mail);
    const waits = async (tool: string) => (await l.check({ ...mail, server: { subjectKey: 'mcp_proxy:mail', tool } })) !== null;
    expect([await waits('list'), await waits('read'), await waits('send'), await waits('new')]).toEqual([false, false, true, true]);
    isHeld = true;
    expect([await waits('list'), await waits('read'), await waits('send'), await waits('new')]).toEqual([true, false, true, true]);
    expect(await l.check({ ...mail, server: { subjectKey: 'mcp_proxy:other', tool: 'x' } })).not.toBeNull();
    // Whoever says it in the configuration doesn't need a review.
    expect(await l.check({ ...mail, changes: false })).toBeNull();
    expect(await l.check({ caller, tool: 'x', origin: 'x' })).not.toBeNull();
  });

  it.each([
    ['nobody has said', null, undefined, true], ['a person has said yes', true, undefined, true], ['a person has said no', false, undefined, false],
    ['the configuration says no', true, false, false], ['the configuration says yes', false, true, true],
  ])('takes a result for text from outside if %s', async (_name, answer, outsideText, marks) => {
    await server([], answer);
    const l = lock();
    expect(await l.received({ ...mail, ...(outsideText === undefined ? {} : { outsideText }) })).toBe(true);
    expect((await l.check(write)) !== null).toBe(marks);
  });

  it('knows nothing of a tool of your own unless it is told', async () => {
    const l = lock();
    await l.received({ caller, tool: 'x', origin: 'x' });
    expect(await l.check(write)).toBeNull();
  });

  it('counts apart what a script does after it has read the text itself, and never holds it', async () => {
    isHeld = true;
    const l = lock();
    const script = await l.begin(caller);
    expect(await l.check(write, { script })).toBeNull();
    await l.received(mail);
    const after = await l.check(write, { script });
    expect(after).toMatchObject({ holds: false });
    after?.noted();
    (await l.check(write, { script, simulated: true }))?.noted();
    await vi.waitFor(async () => expect(await counts()).toEqual(['files__write after mail: 1 script']));
    // The next one is written by somebody who has read the text.
    const next = await l.begin(caller);
    expect(await l.check(write, { script: next })).toMatchObject({ holds: true });
    // Unless that is over an hour ago, and only the script itself has read something since.
    time += HOUR;
    await l.received(mail);
    expect(await l.check(write, { script: next })).toMatchObject({ holds: false });
  });

  it('counts nothing of a call that is only simulated, but a person can be asked about it', async () => {
    const l = lock();
    await l.received(mail);
    (await l.check(write, { simulated: true }))?.noted();
    isHeld = true;
    (await l.check(write, { simulated: true }))?.noted('r1');
    (await l.check(write))?.noted('r1');
    await vi.waitFor(async () => expect(await counts()).toEqual(['files__write after mail: 1 held']));
  });

  it('does nothing without the guard', async () => {
    const l = lock({ enabled: async () => false });
    expect(await l.received(mail)).toBe(true);
    expect(await repo.marked({ profile: 'p', agent: 'a', tokenId: 't' }, 0)).toBeNull();
    await repo.mark({ profile: 'p', agent: 'a', tokenId: 't' }, { source: 'mail', expiresAt: time + 1 });
    expect(await l.check(write)).toBeNull();
    expect(await l.begin(caller)).toEqual({ before: null });
  });

  it('lets everything through that it only counts when the database is gone, and nothing that it holds', async () => {
    const onUnavailable = vi.fn();
    const down = async (): Promise<never> => { throw new Error('db down'); };
    const broken: OutsideTextRepository = { server: down, servers: down, bringsOutsideText: down, saveServer: down, mark: down, marked: down, count: down, counts: down };
    const l = lock({ repo: broken, onUnavailable });
    expect(await l.received(mail)).toBe(true);
    expect(await l.check(write)).toBeNull();
    expect(onUnavailable).toHaveBeenCalledWith('db down');
    isHeld = true;
    expect(await l.received(mail)).toBe(false);
    expect(await l.received(write)).toBe(true); // it brings nothing
    const script = await l.begin(caller);
    expect(await l.check(write, { script })).toMatchObject({ source: 'an unknown place', holds: true });
    // The source is known, but not what the tool does.
    const half = lock({ repo: { ...repo, server: down } });
    await half.received({ ...mail, outsideText: true });
    expect(await half.check(mail)).toMatchObject({ source: 'mail', holds: true });
    // A count that is lost keeps nothing from running.
    (await lock({ repo: { ...repo, count: down }, onUnavailable, onChange: () => { throw new Error('sink'); } }).check(write))?.noted('r');
    await vi.waitFor(() => expect(onUnavailable).toHaveBeenCalledTimes(5));
  });

  it('counts by days', () => {
    expect(dayOf(86_400_000 * 3 - 1)).toBe(2);
    expect(dayOf(86_400_000 * 3)).toBe(3);
  });
});
