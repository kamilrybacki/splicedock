import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import { loadRuntimeProfiles } from '../../../src/services/profiles/runtime/loader.js';
import { stripLegacyProfileCredentials } from '../../../src/services/profiles/runtime/strip-legacy-credentials.js';
import { yamlManifestCodec } from '../../../src/services/profiles/adapters/yaml.js';

const LEGACY = `tools:
  - vault__*
  - gh__*
credentials:
  vault:
    type: header
    name: X-Mcp-Env-VAULT_TOKEN
    value: { mint: vault_token }
enable_code_mode: false
`;

function makeLog() {
  return { info: vi.fn(), warn: vi.fn() };
}

async function insertRaw(store: SplicedockStore, name: string, manifest: string | null, origin = 'file', revision = 3) {
  // @ts-expect-error reach into the private db: a pre-4.0 row cannot be written through the public API
  await store['db'].prepare(
    `INSERT INTO runtime_profiles (name, tools_json, manifest_yaml, revision, origin, created_at, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, 1, 2, 'config-seed')`,
  ).run(name, JSON.stringify(['vault__*', 'gh__*']), manifest, revision, origin);
}

describe('stripLegacyProfileCredentials', () => {
  let store: SplicedockStore;

  beforeEach(async () => { store = await SplicedockStore.open(':memory:'); });
  afterEach(async () => { await store.close(); });

  it('removes the credentials key so the profile loads again', async () => {
    await insertRaw(store, 'workspace', LEGACY);
    const before = await loadRuntimeProfiles(store, new ProfileRegistry(), makeLog(), yamlManifestCodec);
    expect(before).toMatchObject({ loaded: 0, skipped_invalid: 1 });

    const log = makeLog();
    const summary = await stripLegacyProfileCredentials(store, log, yamlManifestCodec);
    expect(summary).toEqual({ migrated: 1, skipped: 0 });

    const row = await store.getRuntimeProfile('workspace');
    expect(row?.manifest_yaml).not.toContain('credentials');
    expect(row?.manifest_yaml).toContain('vault__*');
    expect(row?.revision).toBe(4);
    expect(row?.origin).toBe('file');
    expect(row?.created_at).toBe(1);
    expect(row?.updated_by).toBe('migration:strip-legacy-credentials');
    expect(log.info).toHaveBeenCalledWith(expect.stringContaining('legacy profile credentials'), expect.objectContaining({ name: 'workspace' }));

    const registry = new ProfileRegistry();
    const after = await loadRuntimeProfiles(store, registry, makeLog(), yamlManifestCodec);
    expect(after).toMatchObject({ loaded: 1, skipped_invalid: 0 });
    expect(registry.getProfile('workspace')?.tools).toEqual(['vault__*', 'gh__*']);
  });

  it('is idempotent', async () => {
    await insertRaw(store, 'workspace', LEGACY);
    await stripLegacyProfileCredentials(store, makeLog(), yamlManifestCodec);
    const first = await store.getRuntimeProfile('workspace');
    const summary = await stripLegacyProfileCredentials(store, makeLog(), yamlManifestCodec);
    expect(summary).toEqual({ migrated: 0, skipped: 0 });
    expect(await store.getRuntimeProfile('workspace')).toEqual(first);
  });

  it('leaves manifests without credentials and legacy tools-only rows untouched', async () => {
    await store.upsertRuntimeProfile('ops', ['grafana__*']);
    await insertRaw(store, 'legacy', null);
    const before = await store.listRuntimeProfiles();
    const summary = await stripLegacyProfileCredentials(store, makeLog(), yamlManifestCodec);
    expect(summary).toEqual({ migrated: 0, skipped: 0 });
    expect(await store.listRuntimeProfiles()).toEqual(before);
  });

  it('does not touch a manifest that is still invalid for another reason', async () => {
    const broken = `${LEGACY}bogus_key: 1\n`;
    await insertRaw(store, 'broken', broken);
    const log = makeLog();
    const summary = await stripLegacyProfileCredentials(store, log, yamlManifestCodec);
    expect(summary).toEqual({ migrated: 0, skipped: 1 });
    expect((await store.getRuntimeProfile('broken'))?.manifest_yaml).toBe(broken);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('not migrated'), expect.objectContaining({ name: 'broken' }));
  });

  it('ignores unparseable YAML and non-mapping documents', async () => {
    await insertRaw(store, 'syntax', 'tools: [unclosed');
    await insertRaw(store, 'scalar', 'just a string');
    const summary = await stripLegacyProfileCredentials(store, makeLog(), yamlManifestCodec);
    expect(summary).toEqual({ migrated: 0, skipped: 0 });
  });

  it('migrates several profiles and reports a concurrent write as skipped', async () => {
    await insertRaw(store, 'a', LEGACY);
    await insertRaw(store, 'b', LEGACY);
    const real = store.saveRuntimeProfile.bind(store);
    vi.spyOn(store, 'saveRuntimeProfile').mockImplementationOnce(async () => ({ status: 'conflict', current: null }))
      .mockImplementation(real);
    const summary = await stripLegacyProfileCredentials(store, makeLog(), yamlManifestCodec);
    expect(summary).toEqual({ migrated: 1, skipped: 1 });
  });
});
