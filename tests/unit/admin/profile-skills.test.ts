import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import * as yaml from 'js-yaml';
import { registerProfileRoutes } from '../../../src/services/admin/adapters/fastify/routes/profiles.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import { ProfileService } from '../../../src/services/profiles/base.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { dumpProfileManifest } from '../../../src/services/profiles/adapters/yaml.js';
import { exportProfilesYaml } from '../../../src/services/admin/adapters/fastify/export/yaml.js';
import { profileConfig } from '../../helpers/config.js';
import { renderConfigPage } from '../../../src/services/admin/adapters/fastify/web/pages/config.js';

describe('profile skills: legacy JSON API', () => {
  let app: FastifyInstance;
  let registry: ProfileRegistry;
  let store: SplicedockStore;

  beforeEach(async () => {
    registry = new ProfileRegistry();
    const service = new ProfileService(registry, new ToolRegistry());
    store = await SplicedockStore.open(':memory:');
    app = Fastify({ logger: false });
    registerProfileRoutes(app, registry, service, store);
    await app.ready();
  });
  afterEach(async () => { await app.close(); await store.close(); });

  it('POST accepts skills, persists them and serves them from GET', async () => {
    const create = await app.inject({
      method: 'POST',
      url: '/api/v1/profiles',
      payload: { name: 'ops', tools: ['grafana__*'], skills: ['billing/**', 'refunds'] },
    });
    expect(create.statusCode).toBe(201);
    expect(registry.getProfile('ops')?.skills).toEqual(['billing/**', 'refunds']);

    const row = await store.getRuntimeProfile('ops');
    expect(row?.manifest_yaml).toBeTruthy();
    const persisted = yaml.load(row!.manifest_yaml!) as { skills?: string[] };
    expect(persisted.skills).toEqual(['billing/**', 'refunds']);

    const list = (await app.inject('/api/v1/profiles')).json().data as Array<{ name: string; skills?: string[] }>;
    expect(list.find(p => p.name === 'ops')?.skills).toEqual(['billing/**', 'refunds']);

    const detail = (await app.inject('/api/v1/profiles/ops')).json().data as { skills?: string[] };
    expect(detail.skills).toEqual(['billing/**', 'refunds']);

    const manifest = (await app.inject('/api/v1/profiles/ops/manifest')).json().data as { manifest: string };
    expect((yaml.load(manifest.manifest) as { skills?: string[] }).skills).toEqual(['billing/**', 'refunds']);
  });

  it('POST update falls back to the existing skills when the body omits them', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/profiles',
      payload: { name: 'ops', tools: ['grafana__*'], skills: ['billing/**'] },
    });

    const update = await app.inject({
      method: 'POST',
      url: '/api/v1/profiles',
      payload: { name: 'ops', tools: ['grafana__*', 'vault__*'] },
    });
    expect(update.statusCode).toBe(201);
    expect(registry.getProfile('ops')?.skills).toEqual(['billing/**']);
    expect(registry.getProfile('ops')?.tools).toEqual(['grafana__*', 'vault__*']);
  });

  it('POST update replaces skills when supplied and clears them on an explicit empty list', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/profiles',
      payload: { name: 'ops', tools: ['grafana__*'], skills: ['billing/**'] },
    });

    await app.inject({
      method: 'POST',
      url: '/api/v1/profiles',
      payload: { name: 'ops', tools: ['grafana__*'], skills: ['refunds/**'] },
    });
    expect(registry.getProfile('ops')?.skills).toEqual(['refunds/**']);

    await app.inject({
      method: 'POST',
      url: '/api/v1/profiles',
      payload: { name: 'ops', tools: ['grafana__*'], skills: [] },
    });
    expect(registry.getProfile('ops')?.skills).toEqual([]);
  });
});

describe('profile skills: YAML manifest path', () => {
  let app: FastifyInstance;
  let registry: ProfileRegistry;
  let store: SplicedockStore;

  beforeEach(async () => {
    registry = new ProfileRegistry();
    const service = new ProfileService(registry, new ToolRegistry());
    store = await SplicedockStore.open(':memory:');
    app = Fastify({ logger: false });
    registerProfileRoutes(app, registry, service, store);
    await app.ready();
  });
  afterEach(async () => { await app.close(); await store.close(); });

  it('dumpProfileManifest keeps the skills globs', () => {
    const text = dumpProfileManifest(profileConfig({ tools: ['*'], skills: ['billing/**'], enable_code_mode: false }));
    expect((yaml.load(text) as { skills?: string[] }).skills).toEqual(['billing/**']);
  });

  it('creates and updates a profile manifest without dropping skills', async () => {
    const create = await app.inject({
      method: 'POST',
      url: '/api/v1/profiles/manifest',
      payload: { manifest: 'name: ops\ntools:\n  - grafana__*\nskills:\n  - billing/**\n' },
    });
    expect(create.statusCode).toBe(201);

    const current = (await app.inject('/api/v1/profiles/ops/manifest')).json().data as { manifest: string; revision: number };
    expect((yaml.load(current.manifest) as { skills?: string[] }).skills).toEqual(['billing/**']);

    const updated = 'tools:\n  - grafana__*\n  - vault__*\nskills:\n  - billing/**\n  - refunds/**\n';
    const save = await app.inject({
      method: 'PUT',
      url: '/api/v1/profiles/ops/manifest',
      payload: { manifest: updated, base_revision: current.revision },
    });
    expect(save.statusCode).toBe(200);

    expect(registry.getProfile('ops')?.skills).toEqual(['billing/**', 'refunds/**']);
    const reloaded = (await app.inject('/api/v1/profiles/ops/manifest')).json().data as { manifest: string };
    expect((yaml.load(reloaded.manifest) as { skills?: string[] }).skills).toEqual(['billing/**', 'refunds/**']);
  });
});

describe('profile skills: YAML export', () => {
  it('emits skills only when the profile defines them', () => {
    const registry = new ProfileRegistry();
    registry.addFileProfile('coding', { tools: ['github__*'], skills: ['refunds/**'] });
    registry.addFileProfile('plain', { tools: ['github__*'] });
    registry.addFileProfile('empty', { tools: ['github__*'], skills: [] });

    const parsed = yaml.load(exportProfilesYaml(registry)) as {
      profiles: Record<string, { skills?: string[] }>;
    };
    expect(parsed.profiles.coding.skills).toEqual(['refunds/**']);
    expect(parsed.profiles.plain).not.toHaveProperty('skills');
    expect(parsed.profiles.empty).not.toHaveProperty('skills');
  });
});

describe('profile skills: config page status', () => {
  it('renders an escaped read-only skills summary when status is injected', () => {
    const html = renderConfigPage({
      skillsStatus: {
        enabled: true,
        count: 3,
        rejections: [{ path: 'bad"><script>alert(1)</script>', reason: 'invalid-name' }],
      },
    });
    expect(html).toContain('Skills');
    expect(html).toContain('3');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('shows the disabled state when skills are off', () => {
    const html = renderConfigPage({ skillsStatus: { enabled: false, count: 0, rejections: [] } });
    expect(html).toContain('Skills');
    expect(html.toLowerCase()).toContain('disabled');
  });
});
