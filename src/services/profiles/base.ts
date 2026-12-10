import { minimatch } from 'minimatch';
import type { ProfileRegistry } from './registry.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { McpToolDef } from '../../contracts/internal/mcp/tool.js';

export interface ProfileAccess {
  getToolsForProfile(profileName: string): McpToolDef[];
  isToolAllowedForProfile(profileName: string, toolId: string): boolean;
  isCodeModeEnabled(name: string): boolean;
  /** Skills globs for a profile; undefined means the profile defines none. */
  getSkillsForProfile?(profileName: string): readonly string[] | undefined;
}

export class ProfileService implements ProfileAccess {
  constructor(
    private readonly profiles: ProfileRegistry,
    private readonly tools: ToolRegistry,
  ) {}

  isCodeModeEnabled(name: string): boolean { return this.profiles.isCodeModeEnabled(name); }

  getSkillsForProfile(name: string): readonly string[] | undefined {
    return this.profiles.getProfile(name)?.skills;
  }

  getToolsForProfile(profileName: string): McpToolDef[] {
    const profile = this.profiles.getProfile(profileName);
    if (!profile) return [];
    return this.tools.getAllTools()
      .filter(entry => profile.tools.some(pattern => minimatch(entry.id, pattern)))
      .map(entry => entry.mcpDef);
  }

  isToolAllowedForProfile(profileName: string, toolId: string): boolean {
    const profile = this.profiles.getProfile(profileName);
    if (!profile) return false;
    return profile.tools.some(pattern => minimatch(toolId, pattern));
  }
}
