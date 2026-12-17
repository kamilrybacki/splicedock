import { it, expect } from 'vitest';
import Fastify from 'fastify';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { ProfileService } from '../../../src/services/profiles/base.js';
import { seedProfilesFromConfig, loadRuntimeProfiles } from '../../../src/services/profiles/runtime/loader.js';
import { yamlManifestCodec } from '../../../src/services/profiles/adapters/yaml.js';
import { profileConfig } from '../../helpers/config.js';
import { registerProfileRoutes } from '../../../src/services/admin/adapters/fastify/routes/profiles.js';

it('preserves YAML comments, rejects stale revisions, persists flags and deletion across startup', async () => {
 const store = await SplicedockStore.open(':memory:');
 const app = Fastify(); const registry = new ProfileRegistry();
 const log = { info() {}, warn() {} };
 const configured = { workspace: profileConfig({ tools:['*'], enable_code_mode: false }) };
 try {
  await seedProfilesFromConfig(store, configured, log, yamlManifestCodec);
  await loadRuntimeProfiles(store, registry, log, yamlManifestCodec);
  registerProfileRoutes(app, registry, new ProfileService(registry, new ToolRegistry()), store);
  const current = (await app.inject('/api/v1/profiles/workspace/manifest')).json().data;
  const manifest = '# operator comment\ntools:\n  - "*"\nenable_code_mode: true\n';
  const save = () => app.inject({ method:'PUT', url:'/api/v1/profiles/workspace/manifest', payload:{manifest, base_revision:current.revision} });
  expect((await save()).statusCode).toBe(200);
  expect((await save()).statusCode).toBe(409);
  await seedProfilesFromConfig(store, configured, log, yamlManifestCodec);
  const rebooted = new ProfileRegistry(); await loadRuntimeProfiles(store,rebooted,log, yamlManifestCodec);
  expect(rebooted.isCodeModeEnabled('workspace')).toBe(true);
  expect((await store.getRuntimeProfile('workspace'))?.manifest_yaml).toBe(manifest);
  expect((await app.inject({method:'DELETE',url:'/api/v1/profiles/workspace'})).statusCode).toBe(204);
  await seedProfilesFromConfig(store,configured,log, yamlManifestCodec);
  expect(await store.getRuntimeProfile('workspace')).toBeNull();
 } finally { await app.close(); await store.close(); }
});

it('treats a credentials key in a profile manifest as an ordinary unknown key', async () => {
 const store = await SplicedockStore.open(':memory:');
 const app = Fastify(); const registry = new ProfileRegistry();
 try {
  registerProfileRoutes(app, registry, new ProfileService(registry, new ToolRegistry()), store);
  const manifest = 'name: old\ntools:\n  - "*"\ncredentials: {}\n';
  expect((await app.inject({ method: 'POST', url: '/api/v1/profiles/manifest', payload: { manifest } })).statusCode).toBe(422);
  expect((await app.inject({ method: 'POST', url: '/api/v1/profiles/validate', payload: { manifest } })).statusCode).toBe(422);
 } finally { await app.close(); await store.close(); }
});

it('additively merges new config tools into existing file-origin profiles while preserving UI edits', async () => {
 const store = await SplicedockStore.open(':memory:');
 const app = Fastify(); const registry = new ProfileRegistry();
 const log = { info() {}, warn() {} };
 try {
  await seedProfilesFromConfig(store, { workspace: profileConfig({ tools: ['ssh__*'], enable_code_mode: false }) }, log, yamlManifestCodec);
  await loadRuntimeProfiles(store, registry, log, yamlManifestCodec);
  registerProfileRoutes(app, registry, new ProfileService(registry, new ToolRegistry()), store);

  // Operator enables code mode and adds a UI-only tool.
  const current = (await app.inject('/api/v1/profiles/workspace/manifest')).json().data;
  const uiManifest = 'tools:\n  - ssh__*\n  - custom_ui__*\nenable_code_mode: true\n';
  expect((await app.inject({
   method: 'PUT', url: '/api/v1/profiles/workspace/manifest',
   payload: { manifest: uiManifest, base_revision: current.revision },
  })).statusCode).toBe(200);

  // Helm chart later adds herdr__* to workspace.
  const res = await seedProfilesFromConfig(
   store,
   { workspace: profileConfig({ tools: ['ssh__*', 'herdr__*'], enable_code_mode: false }) },
   log,
   yamlManifestCodec,
  );
  expect(res.merged).toBe(1);

  const rebooted = new ProfileRegistry();
  await loadRuntimeProfiles(store, rebooted, log, yamlManifestCodec);
  expect(rebooted.isCodeModeEnabled('workspace')).toBe(true);
  expect(rebooted.getProfile('workspace')?.tools).toEqual(['ssh__*', 'custom_ui__*', 'herdr__*']);

  // Second restart with identical config is a no-op.
  const res2 = await seedProfilesFromConfig(
   store,
   { workspace: profileConfig({ tools: ['ssh__*', 'herdr__*'], enable_code_mode: false }) },
   log,
   yamlManifestCodec,
  );
  expect(res2.merged).toBe(0);
 } finally { await app.close(); await store.close(); }
});
