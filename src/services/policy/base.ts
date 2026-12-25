// PolicyStore — resolves the effective access policy for a call to a tool.
//
// Resolution order, highest first. Each level REPLACES the ones below it as a
// whole; nothing is merged:
//   1. runtime override for (tool, profile)       profile_policy_overrides
//   2. runtime override for tool, all profiles     policy_overrides
//   3. profiles.<profile>.policy.<tool>            config file / manifest
//   4. policy_defaults.<tool>                      config file
//
// Runtime overrides live in SQLite so they survive restarts and are read on
// every call, which keeps replicas consistent. Listeners registered with
// onChange() hear about every override change so they can drop caches.

import type { ToolAccessPolicy } from '../../config/types.js';
import { logger } from '../../common/logger.js';
import type { PolicyOverrideRepository } from '../../contracts/outbound/repositories.js';
import type { FilePolicySource } from './access.js';

export interface EffectivePolicyView {
  tool: string;
  /** Profile the view was resolved for, or null for callers on no profile. */
  profile: string | null;
  /** Policy from the config file for that profile (profile entry or default). */
  file_policy: ToolAccessPolicy | undefined;
  /** policy_defaults.<tool>, shown so the UI can tell the two apart. */
  default_policy: ToolAccessPolicy | undefined;
  /** All-profiles override. */
  override: ToolAccessPolicy | null;
  /** Override for this profile, when a profile was given. */
  profile_override: ToolAccessPolicy | null;
  /** What a call on that profile is actually evaluated against. */
  effective: ToolAccessPolicy | undefined;
  /** Profiles that carry their own override for this tool. */
  profile_overrides: string[];
}

export type PolicyInvalidator = (tool: string) => void;

/** Throws PolicyCompileError (or another Error) when `policy` cannot be
 *  applied to `tool`, e.g. a `cli` section on a non-cli_passthrough tool. */
export type AccessPolicyValidator = (tool: string, policy: ToolAccessPolicy) => void;

export class PolicyStore {
  private invalidators: PolicyInvalidator[] = [];

  constructor(
    private readonly db: PolicyOverrideRepository,
    private readonly file: FilePolicySource,
    /** The check that every saved override has to pass. */
    readonly validate: AccessPolicyValidator = () => {},
  ) {}

  onChange(fn: PolicyInvalidator): void {
    this.invalidators.push(fn);
  }

  /** Tell listeners that file-side policy for `tool` (or every tool, with
   *  '*') changed, e.g. after a profile edit or SIGHUP reload. */
  notifyFileChange(tool = '*'): void {
    this.fire(tool);
  }

  private fire(tool: string): void {
    for (const fn of this.invalidators) {
      try { fn(tool); } catch (err) {
        logger.warn('policy invalidator threw', {
          tool, error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  filePolicy(tool: string, profile?: string): ToolAccessPolicy | undefined {
    return this.file(tool, profile);
  }

  async effective(tool: string, profile?: string): Promise<ToolAccessPolicy | undefined> {
    if (profile) {
      const scoped = await this.db.getProfilePolicyOverride(tool, profile);
      if (scoped) return scoped;
    }
    const override = await this.db.getPolicyOverride(tool);
    if (override) return override;
    return this.file(tool, profile);
  }

  async view(tool: string, profile?: string): Promise<EffectivePolicyView> {
    const override = await this.db.getPolicyOverride(tool);
    const profileOverride = profile ? await this.db.getProfilePolicyOverride(tool, profile) : null;
    const filePolicy = this.file(tool, profile);
    return {
      tool,
      profile: profile ?? null,
      file_policy: filePolicy,
      default_policy: this.file(tool),
      override,
      profile_override: profileOverride,
      effective: profileOverride ?? override ?? filePolicy,
      profile_overrides: await this.db.listProfilePolicyOverrideProfiles(tool),
    };
  }

  async getOverride(tool: string): Promise<ToolAccessPolicy | null> {
    return await this.db.getPolicyOverride(tool);
  }

  async getProfileOverride(tool: string, profile: string): Promise<ToolAccessPolicy | null> {
    return await this.db.getProfilePolicyOverride(tool, profile);
  }

  private check(tool: string, policy: ToolAccessPolicy, scope: string): void {
    try {
      this.validate(tool, policy);
    } catch (err) {
      logger.warn('policy override rejected', {
        tool, scope, error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  async setProfileOverride(tool: string, profile: string, policy: ToolAccessPolicy, updatedBy: string | null = null): Promise<void> {
    this.check(tool, policy, `profile:${profile}`);
    await this.db.setProfilePolicyOverride(tool, profile, policy, updatedBy);
    this.fire(tool);
    logger.info('profile policy override set', { tool, profile, updated_by: updatedBy });
  }

  async deleteProfileOverride(tool: string, profile: string): Promise<boolean> {
    const existed = await this.db.deleteProfilePolicyOverride(tool, profile);
    if (existed) {
      this.fire(tool);
      logger.info('profile policy override cleared', { tool, profile });
    }
    return existed;
  }

  async setOverride(tool: string, policy: ToolAccessPolicy, updatedBy: string | null = null): Promise<void> {
    this.check(tool, policy, 'all-profiles');
    await this.db.setPolicyOverride(tool, policy, updatedBy);
    this.fire(tool);
    logger.info('policy override set', { tool, updated_by: updatedBy });
  }

  async deleteOverride(tool: string): Promise<boolean> {
    const existed = await this.db.deletePolicyOverride(tool);
    if (existed) {
      this.fire(tool);
      logger.info('policy override cleared', { tool });
    }
    return existed;
  }
}
