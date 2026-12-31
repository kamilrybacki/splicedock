import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NamedItem } from '../../../src/contracts/internal/mcp-guard/subject.js';
import type { ChangeReader } from '../../../src/contracts/outbound/change-reader.js';
import type { KnownServer, OutsideTextRepository } from '../../../src/contracts/outbound/outside-text.js';
import { createHooks } from '../../../src/services/mcp-guard/adapters/hooks/index.js';
import { createServerTools, isContradiction, summaryOf } from '../../../src/services/mcp-guard/server-tools.js';

const KEY = 'mcp_proxy:notes';
const tool = (name: string, description = '', annotations?: Record<string, boolean>): NamedItem => ({ name, description, inputSchema: { type: 'object', properties: { id: { type: 'string' } } }, ...(annotations ? { annotations } : {}) });
const seen = (subjectDigest: string, tools: NamedItem[], address = 'notes:8000') => ({ subjectKey: KEY, subjectDigest, address, manifest: { tools, prompts: [] } });

/** Keeps it in memory, with the same rule for two writers as the database. */
function memory(): OutsideTextRepository {
  const servers = new Map<string, KnownServer>();
  return {
    server: async key => servers.get(key) ?? null,
    servers: async () => [...servers.values()],
    bringsOutsideText: async key => servers.get(key)?.outsideText ?? null,
    saveServer: async server => {
      if ((servers.get(server.subjectKey)?.revision ?? 0) !== server.revision) return false;
      servers.set(server.subjectKey, { ...server, revision: server.revision + 1 });
      return true;
    },
    mark: async () => undefined, marked: async () => null, count: async () => undefined, counts: async () => [],
  };
}

describe('createServerTools', () => {
  let repo: OutsideTextRepository;
  /** Knows a change by its name. */
  const effects = vi.fn<ChangeReader['effects']>();
  beforeEach(() => {
    repo = memory();
    effects.mockReset();
    effects.mockImplementation(async tools => tools.map(({ name, admits }) => {
      const changes = admits || /^(send|delete)/.test(name);
      return { chance: changes ? 0.99912 : 0.03, changes, surely: changes };
    }));
  });
  const service = (more = {}) => createServerTools({ repo, reader: { effects }, now: () => 7, ...more });
  const answers = async () => Object.fromEntries((await repo.server(KEY))?.tools.map(({ name, changes, approved }) => [name, `${changes ? 'changes' : 'reads'}${approved ? ', approved' : ''}`]) ?? []);

  it('asks about each tool once, and again about what is new or different', async () => {
    const tools = service();
    expect(await tools.observe(seen('d1', [tool('get_note', 'Returns a note.'), tool('send_note')]))).toBe(true);
    expect(effects).toHaveBeenCalledExactlyOnceWith([{ name: 'get_note', text: 'Returns a note.', parameters: ['id'], admits: false }, { name: 'send_note', text: '', parameters: ['id'], admits: false }]);
    expect(await repo.server(KEY)).toMatchObject({ subjectDigest: 'd1', address: 'notes:8000', outsideText: null, updatedAt: 7, updatedBy: null, revision: 1, tools: [{ name: 'get_note', changes: false, approved: false, chance: 0.03 }, { name: 'send_note', changes: true, approved: false, chance: 0.999, surely: true }] });
    expect(await tools.observe(seen('d1', [tool('get_note', 'Returns a note.'), tool('send_note')]))).toBe(false);
    expect(effects).toHaveBeenCalledTimes(1);
    await tools.approve(KEY, 'd1', 'op');
    expect(await tools.observe(seen('d2', [tool('send_note'), tool('get_note', 'Returns a note, and marks it as read.'), tool('list')]))).toBe(false);
    expect(effects.mock.lastCall?.[0].map(({ name }) => name)).toEqual(['get_note', 'list']);
    expect(await answers()).toEqual({ send_note: 'changes, approved', get_note: 'reads', list: 'reads' });
    expect(await repo.server(KEY)).toMatchObject({ subjectDigest: 'd2', updatedBy: 'op' });
  });

  it('keeps what a person has said, until the tool is another one', async () => {
    const tools = service();
    await tools.observe(seen('d1', [tool('send_note'), tool('get_note'), tool('mark')]));
    expect(await tools.answer({ subjectKey: KEY, subjectDigest: 'd1', changing: ['mark'], outsideText: false, by: 'op' })).toBe('saved');
    expect(await answers()).toEqual({ send_note: 'reads, approved', get_note: 'reads, approved', mark: 'changes, approved' });
    // The network says the opposite of both. A change that a person knows about stays one, and what looks like one is one again.
    await tools.observe(seen('d2', [tool('send_note', 'Sends it.'), tool('get_note'), tool('mark', 'Marks it.')]));
    expect(await answers()).toEqual({ send_note: 'changes', get_note: 'reads, approved', mark: 'changes' });
    expect(await repo.server(KEY)).toMatchObject({ outsideText: false, updatedBy: 'op' });
    // Another address is another server.
    expect(await tools.observe(seen('d3', [tool('get_note')], 'elsewhere:8000'))).toBe(false);
    expect(await repo.server(KEY)).toMatchObject({ outsideText: null, updatedBy: null, tools: [{ name: 'get_note', approved: false }] });
  });

  it('remembers when a person last said something, and not when the server last changed', async () => {
    let time = 1;
    const tools = service({ now: () => time++ });
    const at = async () => { const { updatedAt, updatedBy } = (await repo.server(KEY)) ?? {}; return [updatedAt, updatedBy]; };
    await tools.observe(seen('d1', [tool('get_note')]));
    await tools.observe(seen('d2', [tool('get_note'), tool('mark')]));
    expect(await at()).toEqual([1, null]);
    time = 10;
    await tools.approve(KEY, 'd2', 'op');
    time = 20;
    await tools.observe(seen('d3', [tool('get_note'), tool('mark'), tool('send_note')]));
    expect(await at()).toEqual([10, 'op']);
    await tools.answer({ subjectKey: KEY, subjectDigest: 'd3', outsideText: true, by: 'ana' });
    expect(await at()).toEqual([20, 'ana']);
  });

  it('takes every tool for a change that nothing could look at, and asks again later', async () => {
    const onUnread = vi.fn();
    effects.mockRejectedValueOnce(new Error('hooks_timeout'));
    const tools = service({ onUnread });
    await tools.observe(seen('d1', [tool('get_note'), tool('list')]));
    expect(onUnread).toHaveBeenCalledExactlyOnceWith('hooks_timeout');
    expect(await answers()).toEqual({ get_note: 'changes', list: 'changes' });
    await tools.answer({ subjectKey: KEY, subjectDigest: 'd1', changing: [], by: 'op' });
    await tools.observe(seen('d2', [tool('get_note'), tool('list'), tool('send_note')]));
    expect(effects.mock.lastCall?.[0].map(({ name }) => name)).toEqual(['send_note']); // a person has said it about the others
    const [without, before] = [createServerTools({ repo: memory() }), createServerTools({ repo, now: () => 9 })];
    await without.observe(seen('d1', [tool('get_note')]));
    expect((await without.get(KEY))?.tools).toMatchObject([{ changes: true }]);
    // Without a network nothing changes, so nothing is written.
    await before.observe(seen('d3', [tool('new')]));
    const { revision } = (await repo.server(KEY))!;
    await before.observe(seen('d3', [tool('new')]));
    expect((await repo.server(KEY))?.revision).toBe(revision);
    await tools.observe(seen('d3', [tool('new')]));
    expect(await answers()).toEqual({ new: 'reads' });
  });

  it('refuses an answer about another version, a server or a tool that is not there', async () => {
    const tools = service();
    const answer = { subjectKey: KEY, subjectDigest: 'd1', changing: ['get_note'], by: 'op' };
    expect(await tools.answer(answer)).toBe('not-found');
    await tools.observe(seen('d1', [tool('get_note')]));
    expect(await tools.answer({ ...answer, subjectDigest: 'd0' })).toBe('stale');
    expect(await tools.answer({ ...answer, changing: ['get_note', 'other'] })).toBe('unknown-tool');
    expect(await answers()).toEqual({ get_note: 'reads' });
    expect(await tools.answer({ subjectKey: KEY, subjectDigest: 'd1', outsideText: true, by: 'op' })).toBe('saved');
    expect(await answers()).toEqual({ get_note: 'reads' }); // nothing was said about it
    expect(await tools.answer({ subjectKey: KEY, subjectDigest: 'd1', outsideText: null, by: 'op' })).toBe('saved');
    expect((await tools.list()).map(({ outsideText }) => outsideText)).toEqual([null]);
    await tools.approve(KEY, 'd0', 'op');
    await tools.approve('mcp_proxy:other', 'd1', 'op');
    expect(await answers()).toEqual({ get_note: 'reads' });
  });

  it('takes no list without an end, and no name without one', async () => {
    const tools = service();
    await tools.observe(seen('d1', [tool('x'.repeat(201)), tool('y'.repeat(200)), ...Array.from({ length: 2_500 }, (_, i) => tool(`t${i}`))]));
    const { tools: known } = (await repo.server(KEY))!;
    expect(known).toHaveLength(2_000);
    expect(known[0]?.name).toBe('y'.repeat(200));
  });

  it('starts again when somebody else has written first, and gives up when that never ends', async () => {
    const save = vi.fn(repo.saveServer).mockResolvedValueOnce(false);
    const tools = createServerTools({ repo: { ...repo, saveServer: save }, reader: { effects } });
    await tools.observe(seen('d1', [tool('get_note')]));
    expect(save).toHaveBeenCalledTimes(2);
    save.mockResolvedValue(false);
    await expect(tools.approve(KEY, 'd1', 'op')).rejects.toThrow('too often');
    expect(save).toHaveBeenCalledTimes(7);
  });
});

describe('what is said about the tools of a server', () => {
  const known = (changes: boolean) => ({ name: 'a', digest: 'x', changes, approved: false });
  it('counts them, and says if a question is open', () => {
    expect(summaryOf({ tools: [known(true), known(false), known(true)], outsideText: null })).toBe('2 of 3 tools change something. Nobody has said yet whether it returns text that others have written');
    expect(summaryOf({ tools: [known(true)], outsideText: true })).toBe('1 of 1 tools changes something. It returns text that others have written');
    expect(summaryOf({ tools: [], outsideText: false })).toBe('0 of 0 tools change something. It returns no text that others have written');
  });

  it('notices a tool that says that it only reads and looks very much like a change', () => {
    expect(isContradiction({ ...known(true), says: 'reads', surely: true })).toBe(true);
    for (const other of [{ ...known(true), says: 'reads' as const }, { ...known(true), surely: true as const }, { ...known(false), says: 'reads' as const, surely: true as const }]) expect(isContradiction(other)).toBe(false);
  });
});

describe('the network', () => {
  const hooks = createHooks({ variables: {} });
  afterAll(() => { hooks.close(); });

  it('tells a change from a tool that only reads, and believes who admits it', async () => {
    const tools = createServerTools({ repo: memory(), reader: hooks });
    await tools.observe(seen('d1', [
      tool('list_notes', 'Lists all notes,\n\tthe newest first.'), tool('delete_note', 'Deletes a note for good.'), tool('get_note', 'Returns a note.', { readOnlyHint: false }),
      tool('send_mail', 'Sends a mail to one or more people.', { readOnlyHint: true }), tool('notiz_anlegen', 'Legt eine neue Notiz an.'),
    ]));
    const known = (await tools.get(KEY))!.tools;
    expect(known.map(({ changes }) => changes)).toEqual([false, true, true, true, true]);
    expect(known.map(({ says }) => says)).toEqual([undefined, undefined, 'changes', 'reads', undefined]);
    expect(await hooks.effects([])).toEqual([]);
  });
});
