// Boot test for the process entrypoint src/main.ts.
//
// main.ts runs at import time and exits via process.exit, so each boot imports
// a fresh copy of the module in-process (vi.resetModules) with the config path,
// database path and admin token taken from the environment, process.exit
// stubbed, and the SIGTERM/SIGHUP handlers it registers captured and fired by
// hand. This keeps the run inside v8 coverage, unlike a child process.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SplicedockStore } from '../../src/services/database/adapters/store.js';
import { createRuntimeSettingsStore } from '../../src/services/database/adapters/runtime-settings-store.js';
import { ADMIN_TOKEN, bootMain, waitReady, type BootOptions, type Booted } from './main-boot-harness.js';
import { PACKAGE_VERSION } from '../../src/version.js';

const booted: Booted[] = [];

async function boot(options: BootOptions = {}): Promise<Booted> {
  const b = await bootMain(options);
  booted.push(b);
  return b;
}

afterEach(async () => {
  const all = booted.splice(0);
  await Promise.all(all.map((b) => b.cleanup()));
});

async function connect(b: Booted): Promise<Client> {
  const client = new Client({ name: 'boot-test', version: '1.0.0' }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${b.mcpUrl}?profile=default`)));
  return client;
}

const PROFILES = { default: { tools: ['*'] } };
const SKILL_PROFILES = { default: { tools: ['*'], skills: ['**'] } };

describe('main.ts boot', () => {
  it('starts with variables that it cannot use and names them', async () => {
    const b = await boot({
      config: { profiles: PROFILES },
      env: { SPLICEDOCK_LOG_LEVEL: 'loud', APPROVAL_TTL_SEC: '10m', SPLICEDOCK_CODE_MODE_JUDGE: 'on' },
    });
    await waitReady(b);
    const log = b.output.join('');
    for (const text of [
      'SPLICEDOCK_LOG_LEVEL is not debug, info, warn or error; observability.logging.level applies',
      'APPROVAL_TTL_SEC is not a whole number of seconds above 0; server.consent.approval_ttl_seconds applies',
      'SPLICEDOCK_CODE_MODE_JUDGE: must be off, observe or enforce',
      'Code Mode refuses every script until the settings of the judge are right',
    ]) expect(log).toContain(text);
  });

  it('boots from a minimal config, serves MCP and the admin API, and shuts down on SIGTERM', async () => {
    const b = await boot({ config: { profiles: PROFILES } });
    await waitReady(b);

    const health = await fetch(`${b.adminUrl}/api/v1/health`);
    expect(await health.json()).toEqual({ data: { status: 'ok' } });

    const client = await connect(b);
    try {
      expect(client.getServerVersion()?.name).toBeTruthy();
      const { tools } = await client.listTools();
      expect(Array.isArray(tools)).toBe(true);
    } finally {
      await client.close();
    }

    expect(await b.shutdown()).toBe(0);
    await expect(fetch(`${b.adminUrl}/api/v1/health`)).rejects.toThrow();
  });

  it('serves the authenticated admin API with the configured token', async () => {
    const b = await boot({ config: { profiles: PROFILES } });
    await waitReady(b);

    const anonymous = await fetch(`${b.adminUrl}/api/v1/status`);
    expect(anonymous.status).toBe(401);
    const authed = await fetch(`${b.adminUrl}/api/v1/status`, { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
    expect(authed.status).toBe(200);
    // Dockwatch routes only exist when the MCP guard is enabled.
    const dockwatch = await fetch(`${b.adminUrl}/api/v1/dockwatch`, { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
    expect(dockwatch.status).toBe(404);
    await b.shutdown();
  });

  it('keeps serving after SIGHUP reloads a valid config, and after an invalid one', async () => {
    const b = await boot({ config: { profiles: PROFILES } });
    await waitReady(b);

    b.signal('SIGHUP');
    await writeFile(join(b.dir, 'splicedock.json'), '{"server": {"port": "not-a-port"}}');
    b.signal('SIGHUP');
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect((await fetch(`${b.adminUrl}/api/v1/health`)).ok).toBe(true);
    await b.shutdown();
  });

  it('ignores a second signal while shutdown is already running', async () => {
    const b = await boot({ config: { profiles: PROFILES } });
    await waitReady(b);
    b.signal('SIGINT');
    b.signal('SIGINT');
    expect(await b.exited).toBe(0);
  });

  it('boots with the MCP guard, Dockwatch and skills subsystems enabled', async () => {
    const b = await boot({
      config: { profiles: SKILL_PROFILES, mcp_guard: { enabled: true } },
      prepare: async ({ dir }) => {
        const skills = join(dir, 'skills');
        await mkdir(join(skills, 'alpha'), { recursive: true });
        await writeFile(join(skills, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha skill\n---\nbody\n');
        return { skills: { enabled: true, dirs: [skills], scan: { enabled: true, onSuspicious: 'review', semantic: false } } };
      },
    });
    await waitReady(b);

    const client = await connect(b);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toContain('skills__list');
      expect(client.getInstructions()).toContain('alpha');
    } finally {
      await client.close();
    }

    const dockwatch = await fetch(`${b.adminUrl}/api/v1/dockwatch`, { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
    expect(dockwatch.status).toBe(200);
    expect(await b.shutdown()).toBe(0);
  });

  it('starts although the model that reviews new skills does not answer', async () => {
    let asked = 0;
    const model = createServer(() => { asked += 1; });
    await new Promise<void>((resolve) => { model.listen(0, '127.0.0.1', resolve); });
    try {
      const b = await boot({
        config: { profiles: SKILL_PROFILES },
        env: {
          SPLICEDOCK_SKILLS_JUDGE_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`,
          SPLICEDOCK_SKILLS_JUDGE_MODEL: 'silent',
        },
        prepare: async ({ dir }) => {
          const skills = join(dir, 'skills');
          await mkdir(join(skills, 'alpha'), { recursive: true });
          await writeFile(join(skills, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha skill\n---\nbody\n');
          return { skills: { enabled: true, dirs: [skills], scan: { enabled: true, semantic: true } } };
        },
      });
      await waitReady(b); // sooner than one request to the model gives up
      await vi.waitFor(() => { expect(asked).toBe(1); });
      const client = await connect(b);
      expect(client.getInstructions() ?? '').not.toContain('alpha'); // it waits for the model
      await client.close();
      expect(await b.shutdown()).toBe(0);
    } finally {
      model.closeAllConnections();
      model.close();
    }
  });

  it('serves the admin UI pages with skills and the guard enabled, and rescans skills', async () => {
    const b = await boot({
      config: { profiles: SKILL_PROFILES, mcp_guard: { enabled: true } },
      prepare: async ({ dir }) => {
        const skills = join(dir, 'skills');
        await mkdir(join(skills, 'alpha'), { recursive: true });
        await writeFile(join(skills, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha skill\n---\nbody\n');
        return { skills: { enabled: true, dirs: [skills], scan: { enabled: true, onSuspicious: 'review', semantic: false } } };
      },
    });
    await waitReady(b);

    const login = await fetch(`${b.adminUrl}/admin/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: ADMIN_TOKEN }),
      redirect: 'manual',
    });
    expect(login.status).toBe(302);
    const cookie = (login.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');

    for (const page of ['/admin/', '/admin/skills', '/admin/config', '/admin/dockwatch', '/admin/tools']) {
      const res = await fetch(`${b.adminUrl}${page}`, { headers: { cookie } });
      expect(res.status, page).toBe(200);
    }
    const rescan = await fetch(`${b.adminUrl}/admin/skills/refresh`, { method: 'POST', headers: { cookie, 'x-splicedock-csrf': '1' } });
    expect(rescan.status).toBe(200);
    expect(await b.shutdown()).toBe(0);
  });

  it('serves the MCP review queue when the guard is enabled', async () => {
    const b = await boot({ config: { profiles: PROFILES, mcp_guard: { enabled: true } } });
    await waitReady(b);
    const res = await fetch(`${b.adminUrl}/api/v1/mcp-reviews`, { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
    expect(res.status).toBe(200);
    expect(await b.shutdown()).toBe(0);
  });

  it('boots with OTLP tracing, pretty logs, a drain timeout and required profile tokens', async () => {
    const b = await boot({
      config: {
        profiles: PROFILES,
        server: { require_profile_token: true },
        observability: { logging: { level: 'error', format: 'pretty' }, otlp: { enabled: true, endpoint: 'http://127.0.0.1:9' } },
      },
      env: { SPLICEDOCK_DRAIN_TIMEOUT_MS: '500', SPLICEDOCK_LOG_FORMAT: 'pretty' },
    });
    await waitReady(b);
    expect(await b.shutdown()).toBe(0);
  });

  it('boots with the skills discovery-hints runtime toggle on', async () => {
    const b = await boot({
      config: { profiles: SKILL_PROFILES },
      prepare: async ({ dir, dbPath }) => {
        const skills = join(dir, 'skills');
        await mkdir(join(skills, 'alpha'), { recursive: true });
        await writeFile(join(skills, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha skill\n---\nbody\n');
        // Runtime toggles live in the database; seed it before the gateway opens it.
        const store = await SplicedockStore.open(dbPath);
        await createRuntimeSettingsStore(store.consentDatabase()).set('skills.discoveryHints', 'on', 'boot-test', Date.now());
        await store.close();
        return { skills: { enabled: true, dirs: [skills], scan: { enabled: true, onSuspicious: 'review', semantic: false } } };
      },
    });
    await waitReady(b);

    const client = await connect(b);
    try {
      expect(client.getServerVersion()).toBeDefined();
      expect(client.getInstructions()).toContain('alpha');
      const { tools } = await client.listTools();
      expect(tools.length).toBeGreaterThan(0);
    } finally {
      await client.close();
    }
    expect(await b.shutdown()).toBe(0);
  });

  it('boots with skills disabled and exposes no skills tools', async () => {
    const b = await boot({ config: { profiles: PROFILES } });
    await waitReady(b);
    const client = await connect(b);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).not.toContain('skills__list');
    } finally {
      await client.close();
    }
    await b.shutdown();
  });
});

describe('main.ts failed boots', () => {
  async function expectFailure(options: BootOptions, message: string): Promise<void> {
    const b = await boot(options);
    expect(await b.exited).toBe(1);
    const log = b.output.join('');
    expect(log).toContain('startup failed');
    expect(log).toContain(message);
  }

  it('exits 1 when the config file does not exist', async () => {
    await expectFailure({ omitConfig: true }, 'Failed to load config from');
  });

  it('exits 1 on a config that fails schema validation', async () => {
    await expectFailure({ rawConfig: '{"server": {"port": "not-a-port"}}' }, 'Failed to load config from');
  });

  it('exits 1 on a config that is not valid YAML or JSON', async () => {
    await expectFailure({ rawConfig: 'server: [unterminated' }, 'Failed to load config from');
  });

  it('exits 1 when strong consent is enabled without an rp_id and origin', async () => {
    await expectFailure({ config: { profiles: PROFILES, server: { consent: { enabled: true } } } }, 'rp_id');
  });

  it.each(['mcpPort', 'adminPort'] as const)('exits 1 when something else uses the %s', async port => {
    const other = createServer();
    await expectFailure({
      config: { profiles: PROFILES },
      prepare: async paths => { await new Promise<void>(resolve => { other.listen(paths[port], '127.0.0.1', resolve); }); return undefined; },
    }, 'EADDRINUSE').finally(() => { other.close(); });
  });

  it('names the SQLite file that it cannot use', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'splicedock-no-file-'));
    await expectFailure({ config: { profiles: PROFILES }, env: { SPLICEDOCK_DB_PATH: folder } }, `cannot use the SQLite file ${folder}: unable to open`)
      .finally(() => rm(folder, { recursive: true }));
  });

  it('exits 1 when SPLICEDOCK_DB_DSN is not a postgres URL', async () => {
    await expectFailure({ config: { profiles: PROFILES }, env: { SPLICEDOCK_DB_DSN: 'mysql://nope' } }, 'postgres');
  });

  it('exits 1 when SPLICEDOCK_DB_DSN is set but empty', async () => {
    await expectFailure({ config: { profiles: PROFILES }, env: { SPLICEDOCK_DB_DSN: ' ' } }, 'set but empty');
  });

  it('exits 1 when postgres is required but no DSN is set', async () => {
    await expectFailure({ config: { profiles: PROFILES }, env: { SPLICEDOCK_REQUIRE_POSTGRES: '1' } }, 'SPLICEDOCK_REQUIRE_POSTGRES is on');
  });
});

describe('main.ts arguments', () => {
  it.each([
    ['--version', 0, `${PACKAGE_VERSION}\n`],
    ['--help', 0, 'usage: splicedock '],
    ['--config', 2, 'unknown argument: --config\nusage: splicedock '],
  ])('answers %s instead of starting the gateway', async (subcommand, code, text) => {
    const b = await boot({ subcommand, config: { profiles: PROFILES } });
    expect(await b.exited).toBe(code);
    expect(b.output.join('').startsWith(text)).toBe(true);
  });
});

describe('main.ts db subcommand', () => {
  it('prints usage and exits 2 for an unknown db subcommand', async () => {
    const b = await boot({ subcommand: 'db', omitConfig: true });
    expect(await b.exited).toBe(2);
    expect(b.output.join('')).toContain('usage: db migrate-sqlite-to-pg');
  });
});
