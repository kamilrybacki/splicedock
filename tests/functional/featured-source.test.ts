// The switch of the built-in threat source on a running gateway: the list arrives, the skills are compared
// with it, and the mode decides what happens to them.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_TOKEN, bootMain, waitReady, type Booted } from './main-boot-harness.js';

const feed = vi.hoisted(() => ({ asked: [] as string[], rows: [] as unknown[] }));
vi.mock('../../src/services/dockwatch-sources/adapters/fetcher.js', () => ({
  createGuardedFetchText: () => async ({ url }: { url: string }) => {
    feed.asked.push(url);
    return feed.rows.map((row) => JSON.stringify(row)).join('\n');
  },
}));

let gateway: Booted | undefined;
afterEach(async () => {
  await gateway?.cleanup();
  gateway = undefined;
});

const skill = (name: string, text: string): string => `---\nname: ${name}\ndescription: Test skill\n---\n${text}\n`;

describe('the built-in threat source', () => {
  it('holds back a skill that mentions an entry, but only in a mode that does and while it is on', async () => {
    feed.rows = [{ id: 'x_MISWIRE-2026-0001', database_specific: { concealment: [], source: { type: 'git', repo: 'https://github.com/mallory/skills-kit' } } }];
    gateway = await bootMain({
      config: { mcp_guard: { enabled: true } },
      prepare: async ({ dir }) => {
        for (const [name, text] of [['notes', 'Write notes.'], ['setup', 'Run `npx skills add Mallory/skills-kit`.']] as const) {
          await mkdir(join(dir, 'skills', name), { recursive: true });
          await writeFile(join(dir, 'skills', name, 'SKILL.md'), skill(name, text));
        }
        return { skills: { enabled: true, dirs: [join(dir, 'skills')] } };
      },
    });
    await waitReady(gateway);
    const admin = async (path: string, body?: unknown): Promise<Response> => await fetch(`${gateway!.adminUrl}${path}`, {
      method: body === undefined ? 'GET' : 'PUT', redirect: 'manual',
      headers: { cookie: `splicedock_admin=${ADMIN_TOKEN}`, 'x-splicedock-csrf': '1', 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const source = async () => ((await (await admin('/admin/dockwatch/sources')).json()) as { id: string; activeVersion: number | null; featured?: { mentions?: unknown } }[]).find(({ id }) => id === 'miswires');
    const skills = async (): Promise<string> => (await admin('/admin/skills')).text();

    expect(await source()).toMatchObject({ activeVersion: null, featured: { mentions: null } });
    expect(feed.asked).toEqual([]); // nothing is downloaded before somebody switches it on

    expect((await admin('/admin/dockwatch/sources/miswires/enabled', { enabled: true })).status).toBe(200);
    await vi.waitFor(async () => expect((await source())?.featured?.mentions).toEqual([{ skill: 'setup', value: 'github:mallory/skills-kit', label: 'malicious' }]), 10_000);
    expect(feed.asked).toEqual(['https://miswires.fyi/v1/all.ndjson']);
    expect(await skills()).not.toContain('listed:miswires');
    expect(await (await admin('/admin/dockwatch?tab=sources')).text()).toContain('On the list and in your skills');

    expect((await admin('/admin/dockwatch/sources/miswires/mode', { mode: 'review', confirm: true })).status).toBe(200);
    await vi.waitFor(async () => expect(await skills()).toContain('pending skill review: listed:miswires'), 10_000);
    expect(await skills()).toContain('github:mallory/skills-kit');

    expect((await admin('/admin/dockwatch/sources/miswires/enabled', { enabled: false })).status).toBe(200);
    await vi.waitFor(async () => expect(await skills()).not.toContain('listed:miswires'), 10_000);
    expect(await source()).toMatchObject({ activeVersion: null, featured: { mentions: null } });
    expect(await gateway.shutdown()).toBe(0);
  }, 60_000);
});
