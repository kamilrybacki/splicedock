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
  /** Agent-authored skills (ADR 0015); absent means off. */
  isSkillImportEnabled?(profileName: string): boolean;
  isSkillLearnEnabled?(profileName: string): boolean;
}

/** Which agent-authored skill roots are configured and usable (ADR 0015). A
 *  profile flag grants nothing unless the matching root exists. */
export interface AgentSkillAvailability {
  readonly import: boolean;
  readonly learn: boolean;
}

const NO_AGENT_SKILL_ROOTS: AgentSkillAvailability = { import: false, learn: false };

export class ProfileService implements ProfileAccess {
  constructor(
    private readonly profiles: ProfileRegistry,
    private readonly tools: ToolRegistry,
    private readonly agentSkills: AgentSkillAvailability = NO_AGENT_SKILL_ROOTS,
  ) {}

  /** The profile flag AND a configured import root; unknown profiles are false. */
  isSkillImportEnabled(name: string): boolean {
    return this.agentSkills.import && this.profiles.getProfile(name)?.skill_import === true;
  }

  /** The profile flag AND a configured learn root; unknown profiles are false. */
  isSkillLearnEnabled(name: string): boolean {
    return this.agentSkills.learn && this.profiles.getProfile(name)?.skill_learn === true;
  }

  isCodeModeEnabled(name: string): boolean { return this.profiles.isCodeModeEnabled(name); }

  getSkillsForProfile(name: string): readonly string[] | undefined {
    return this.profiles.getProfile(name)?.skills;
  }

  /** By name: the registry holds upstream tools in the order in which their servers answered, and
   *  a list that changes its order costs an agent its prompt cache. */
  getToolsForProfile(profileName: string): McpToolDef[] {
    const profile = this.profiles.getProfile(profileName);
    if (!profile) return [];
    return this.tools.getAllTools()
      .filter(entry => profile.tools.some(pattern => minimatch(entry.id, pattern)))
      .map(entry => entry.mcpDef)
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  isToolAllowedForProfile(profileName: string, toolId: string): boolean {
    const profile = this.profiles.getProfile(profileName);
    if (!profile) return false;
    return profile.tools.some(pattern => minimatch(toolId, pattern));
  }
}
