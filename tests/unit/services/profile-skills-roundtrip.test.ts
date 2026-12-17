// The profile `skills` globs must survive every hop a profile takes:
// the manifest codec, the DB profile repository, the runtime loader, and the
// v5.1.0 additive merge of new config tools into file-origin DB profiles.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { profileConfig } from '../../helpers/config.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import {
  loadRuntimeProfiles,
  seedProfilesFromConfig,
} from '../../../src/services/profiles/runtime/loader.js';
import {
  dumpProfileManifest,
  parseProfileManifest,
  yamlManifestCodec,
} from '../../../src/services/profiles/adapters/yaml.js';

const log = { info: () => {}, warn: () => {} };

describe('profile skills round-trip', () => {
  it('round-trips skills through the manifest codec', () => {
    const profile = profileConfig({
      tools: ['*'],
      enable_code_mode: false,
      skills: ['acme/**', 'refunds'],
    });
    const text = dumpProfileManifest(profile);
    expect(text).toContain('skills:');
    expect(parseProfileManifest(text, 'p').profile.skills).toEqual(['acme/**', 'refunds']);
  });

  describe('DB profile repository', () => {
    let store: SplicedockStore;

    beforeEach(async () => { store = await SplicedockStore.open(':memory:'); });
    afterEach(async () => { await store.close(); });

    it('persists skills in the stored manifest and reloads them into the registry', async () => {
      await seedProfilesFromConfig(
        store,
        { ops: { tools: ['grafana__*'], skills: ['acme/**'] } } as never,
        log,
        yamlManifestCodec,
      );

      const row = await store.getRuntimeProfile('ops');
      expect(row?.manifest_yaml).toContain('skills:');

      const registry = new ProfileRegistry();
      await loadRuntimeProfiles(store, registry, log, yamlManifestCodec);
      expect(registry.getProfile('ops')?.skills).toEqual(['acme/**']);
    });

    it('preserves skills when the additive merge adds a new config tool', async () => {
      // A file-origin profile already carries skills (seeded or UI-edited).
      await seedProfilesFromConfig(
        store,
        { ops: { tools: ['ssh__*'], skills: ['acme/**'] } } as never,
        log,
        yamlManifestCodec,
      );

      // Helm later adds a tool; the merge must not drop the existing skills.
      const merged = await seedProfilesFromConfig(
        store,
        { ops: { tools: ['ssh__*', 'herdr__*'], skills: ['acme/**'] } } as never,
        log,
        yamlManifestCodec,
      );
      expect(merged.merged).toBe(1);

      const row = await store.getRuntimeProfile('ops');
      const parsed = parseProfileManifest(row!.manifest_yaml!, 'ops').profile;
      expect(parsed.tools).toEqual(['ssh__*', 'herdr__*']);
      expect(parsed.skills).toEqual(['acme/**']);

      const registry = new ProfileRegistry();
      await loadRuntimeProfiles(store, registry, log, yamlManifestCodec);
      expect(registry.getProfile('ops')?.skills).toEqual(['acme/**']);
    });

    it('additively merges new config skills into an existing file-origin profile', async () => {
      await seedProfilesFromConfig(
        store,
        { ops: { tools: ['ssh__*'], skills: ['acme/**'] } } as never,
        log,
        yamlManifestCodec,
      );

      const merged = await seedProfilesFromConfig(
        store,
        { ops: { tools: ['ssh__*'], skills: ['acme/**', 'refunds/**'] } } as never,
        log,
        yamlManifestCodec,
      );
      expect(merged.merged).toBe(1);

      const row = await store.getRuntimeProfile('ops');
      const parsed = parseProfileManifest(row!.manifest_yaml!, 'ops').profile;
      expect(parsed.skills).toEqual(['acme/**', 'refunds/**']);
    });
  });
});
