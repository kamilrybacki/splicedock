import { describe, it, expect, beforeEach } from 'vitest';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { PolicyStore } from '../../../src/services/policy/base.js';
import { AccessPolicyError, createAccessPolicyValidator } from '../../../src/services/policy/access.js';
import type { ToolAccessPolicy } from '../../../src/config/types.js';
import type { ToolConfig } from '../../../src/config/schema.js';
import { builtinCliProfiles } from '../../helpers/cli-profiles.js';
import { cliPassthroughTool } from '../../helpers/config.js';

const cliTool = (name: string, command = 'echo'): ToolConfig =>
  cliPassthroughTool({ name, description: 'tool for tests', command, env: [], timeout_ms: 5000 });
const tools: Record<string, ToolConfig> = {
  a: cliTool('a'), b: cliTool('b'), k: cliTool('k', 'kubectl'),
};
const cli = (c: Record<string, unknown>): ToolAccessPolicy => ({ cli: { max_args: 256, audit: false, ...c } } as ToolAccessPolicy);

describe('PolicyStore', () => {
  let store: PolicyStore;
  let files: Record<string, ToolAccessPolicy | undefined>;
  let profileFiles: Record<string, ToolAccessPolicy | undefined>;
  beforeEach(async () => {
    files = {};
    profileFiles = {};
    const source = (tool: string, profile?: string) =>
      (profile ? profileFiles[`${profile}:${tool}`] : undefined) ?? files[tool];
    store = new PolicyStore(
      await SplicedockStore.open(':memory:'), source,
      createAccessPolicyValidator(name => tools[name], builtinCliProfiles),
    );
  });

  it('effective returns the file policy when no override exists', async () => {
    files.a = cli({ deny_subcommands: ['delete'] });
    expect((await store.effective('a'))?.cli?.deny_subcommands).toEqual(['delete']);
  });

  it('effective is undefined when neither file nor override has a policy', async () => {
    expect(await store.effective('a')).toBeUndefined();
  });

  it('effective returns the override when one is set', async () => {
    files.a = cli({ deny_subcommands: ['delete'] });
    await store.setOverride('a', cli({ max_args: 100, allow_subcommands: ['get'] }));
    expect((await store.effective('a'))?.cli?.allow_subcommands).toEqual(['get']);
  });

  it('the profile entry replaces the default entry whole', async () => {
    files.a = cli({ deny_subcommands: ['delete'] });
    profileFiles['ops:a'] = { require_strong: true };
    expect(await store.effective('a', 'ops')).toEqual({ require_strong: true });
    expect((await store.effective('a', 'dev'))?.cli?.deny_subcommands).toEqual(['delete']);
  });

  it('view exposes file/default/override/effective', async () => {
    files.a = cli({ max_args: 256 });
    profileFiles['ops:a'] = cli({ max_args: 128 });
    await store.setOverride('a', cli({ max_args: 10, audit: true }));
    const v = await store.view('a', 'ops');
    expect(v.profile).toBe('ops');
    expect(v.file_policy?.cli?.max_args).toBe(128);
    expect(v.default_policy?.cli?.max_args).toBe(256);
    expect(v.override?.cli?.max_args).toBe(10);
    expect(v.profile_override).toBeNull();
    expect(v.effective?.cli?.max_args).toBe(10);
  });

  it('rejects an override with a malformed regex', async () => {
    await expect(store.setOverride('a', cli({ deny_args_regex: ['[broken'] }))).rejects.toThrow(AccessPolicyError);
    await expect(store.setOverride('a', cli({ deny_args_regex: ['[broken'] }))).rejects.toThrow(/^cli:/);
    expect(await store.getOverride('a')).toBeNull();
  });

  it('rejects an override whose bare requirement names a value-taking flag of the tool', async () => {
    const bad = cli({ require_args: ['--namespace'] });
    await expect(store.setOverride('k', bad)).rejects.toThrow(/bare requirement "--namespace"/);
    expect((await store.view('k')).override).toBeNull();
    await store.setOverride('k', cli({ require_args: ['--namespace=apps'] }));
    expect((await store.view('k')).override).not.toBeNull();
  });

  it('rejects an override for an unknown tool, and cli rules on a non-cli tool', async () => {
    await expect(store.setOverride('nope', cli({}))).rejects.toThrow(/no tool named/);
    tools.h = { type: 'http', name: 'h' } as unknown as ToolConfig;
    try {
      await expect(store.setOverride('h', cli({}))).rejects.toThrow(/cli_passthrough tools only/);
      await expect(store.setOverride('h', { require_strong: true })).resolves.toBeUndefined();
    } finally { delete tools.h; }
  });

  it('deleteOverride returns true on hit, false otherwise', async () => {
    await store.setOverride('a', cli({ max_args: 10 }));
    expect(await store.deleteOverride('a')).toBe(true);
    expect(await store.deleteOverride('a')).toBe(false);
  });

  it('onChange listeners fire on set, delete and file change', async () => {
    const seen: string[] = [];
    store.onChange(t => seen.push(t));
    await store.setOverride('a', cli({ max_args: 10 }));
    await store.setOverride('b', cli({ max_args: 20 }));
    await store.deleteOverride('a');
    store.notifyFileChange();
    expect(seen).toEqual(['a', 'b', 'a', '*']);
  });

  describe('profile overrides', () => {
    const file = cli({ deny_subcommands: ['delete'] });
    const glob = cli({ max_args: 100, allow_subcommands: ['get'] });
    const prof = cli({ max_args: 50, allow_subcommands: ['get', 'delete'] });

    it('resolves profile override -> all-profiles override -> file policy', async () => {
      files.k = file;
      expect((await store.effective('k', 'ops'))?.cli?.deny_subcommands).toEqual(['delete']);
      await store.setOverride('k', glob);
      expect((await store.effective('k', 'ops'))?.cli?.allow_subcommands).toEqual(['get']);
      await store.setProfileOverride('k', 'ops', prof);
      expect((await store.effective('k', 'ops'))?.cli?.allow_subcommands).toEqual(['get', 'delete']);
      expect((await store.effective('k', 'dev'))?.cli?.allow_subcommands).toEqual(['get']);
      expect((await store.effective('k'))?.cli?.allow_subcommands).toEqual(['get']);
    });

    it('lists profiles and removes an override', async () => {
      await store.setProfileOverride('k', 'b', prof);
      await store.setProfileOverride('k', 'a', prof);
      expect((await store.view('k')).profile_overrides).toEqual(['a', 'b']);
      expect(await store.deleteProfileOverride('k', 'a')).toBe(true);
      expect(await store.deleteProfileOverride('k', 'a')).toBe(false);
      expect(await store.getProfileOverride('k', 'a')).toBeNull();
    });

    it('rejects an uncompilable profile override without storing it', async () => {
      await expect(store.setProfileOverride('k', 'ops', cli({ deny_args_regex: ['[broken'] }))).rejects.toBeInstanceOf(AccessPolicyError);
      expect(await store.getProfileOverride('k', 'ops')).toBeNull();
    });

    it('fires change listeners', async () => {
      const seen: string[] = [];
      store.onChange(t => seen.push(t));
      await store.setProfileOverride('k', 'ops', prof);
      await store.deleteProfileOverride('k', 'ops');
      expect(seen).toEqual(['k', 'k']);
    });
  });
});
