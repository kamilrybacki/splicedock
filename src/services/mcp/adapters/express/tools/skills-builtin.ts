// Builtin fallback for the Skills extension (SEP-2640): clients that consume
// tools only still need to discover and read skills. `skills__list` and
// `skills__get` return the same catalog data the resource path serves, through
// the same SkillRegistry core, so profile gating, limits and integrity checks
// have one implementation. Registration is optional: without a registry (or a
// skill source) neither tool exists.

import type { CompatibilityCallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { currentCaller } from '../../../../../common/request/context.js';
import {
  SKILL_FILE_NAME,
  SkillError,
  SkillNotFoundError,
  SkillRegistry,
  type Skill,
} from '../../../../skills/base.js';
import {
  registerBuiltinTool,
  unregisterBuiltinTool,
  type BuiltinProfileAccess,
  type BuiltinTool,
} from './builtin.js';

export const SKILLS_LIST_TOOL = 'skills__list';
export const SKILLS_GET_TOOL = 'skills__get';

/** Globs matched against a skill path, name and URI for one caller profile. */
export type SkillProfileGlobs = (profile: string | undefined) => readonly string[] | undefined;

export interface SkillsBuiltinAccess {
  readonly registry: SkillRegistry;
  /**
   * Per-profile skill globs (ADR 0012). Absent means the catalog is served
   * ungated; returning undefined means the profile may see no skills.
   */
  readonly profileGlobs?: SkillProfileGlobs;
}

/**
 * A profile that serves skills gets the fallback tools automatically; an
 * explicit `skills__*` entry in `tools:` still works for any other profile.
 */
function skillsToolAvailable(name: string, access: BuiltinProfileAccess): boolean {
  return access.hasSkills || access.isToolAllowed(name);
}

const text = (value: string): CompatibilityCallToolResult => ({ content: [{ type: 'text', text: value }] });
const errorText = (value: string): CompatibilityCallToolResult => ({ ...text(value), isError: true });

/** All globs for the current caller; `['**']` when no resolver is wired. */
function globsFor(access: SkillsBuiltinAccess): readonly string[] {
  if (!access.profileGlobs) return ['**'];
  return access.profileGlobs(currentCaller()?.profile) ?? [];
}

function errorFor(error: unknown): CompatibilityCallToolResult {
  // Unknown and ungated URIs share one message, so a caller learns nothing
  // about skills served to other profiles.
  if (error instanceof SkillNotFoundError) return errorText('unknown skill or resource');
  if (error instanceof SkillError) return errorText(error.message);
  return errorText('skills are unavailable');
}

function findskill(access: SkillsBuiltinAccess, uri: string): Skill {
  return access.registry.get(uri, globsFor(access));
}

/** Every permitted skill, following registry pagination to the end. */
function listAll(access: SkillsBuiltinAccess): Skill[] {
  const globs = globsFor(access);
  const skills: Skill[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10_000; page += 1) {
    const result = access.registry.list(globs, cursor);
    skills.push(...result.skills);
    cursor = result.nextCursor;
    if (cursor === undefined) return skills;
  }
  return skills;
}

function skillsListTool(access: SkillsBuiltinAccess): BuiltinTool {
  const def: Tool = {
    name: SKILLS_LIST_TOOL,
    description: 'List the skills this profile may use (name, description and SKILL.md uri).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  };
  return {
    def,
    listPosition: 'tail',
    availableFor: (access) => skillsToolAvailable(SKILLS_LIST_TOOL, access),
    async call() {
      try {
        const skills = listAll(access).map((skill) => ({
          name: skill.frontmatter.name,
          description: skill.frontmatter.description,
          uri: skill.uri,
        }));
        return text(JSON.stringify({ skills }));
      } catch (error) {
        return errorFor(error);
      }
    },
  };
}

function skillsGetTool(access: SkillsBuiltinAccess): BuiltinTool {
  const def: Tool = {
    name: SKILLS_GET_TOOL,
    description: 'Read one skill: its SKILL.md text, frontmatter and complete file manifest.',
    inputSchema: {
      type: 'object',
      properties: { uri: { type: 'string', minLength: 1 } },
      required: ['uri'],
      additionalProperties: false,
    },
  };
  return {
    def,
    listPosition: 'tail',
    availableFor: (access) => skillsToolAvailable(SKILLS_GET_TOOL, access),
    async call(args) {
      const uri = args.uri;
      if (typeof uri !== 'string' || uri.length === 0) return errorText('invalid input: uri is required');
      try {
        const skill = findskill(access, uri);
        const { bytes } = await access.registry.readFile(uri, SKILL_FILE_NAME, globsFor(access));
        const content = new TextDecoder().decode(bytes);
        return text(
          JSON.stringify({
            uri: skill.uri,
            name: skill.frontmatter.name,
            description: skill.frontmatter.description,
            content,
            frontmatter: skill.frontmatter,
            resources: skill.resources,
          }),
        );
      } catch (error) {
        return errorFor(error);
      }
    },
  };
}

/**
 * Install the Skills fallback tools, or remove them when no registry is
 * available. Idempotent: calling it again replaces the previous access.
 */
export function registerSkillsBuiltinTools(access: SkillsBuiltinAccess | undefined): void {
  if (!access) {
    unregisterBuiltinTool(SKILLS_LIST_TOOL);
    unregisterBuiltinTool(SKILLS_GET_TOOL);
    return;
  }
  registerBuiltinTool(skillsListTool(access));
  registerBuiltinTool(skillsGetTool(access));
}
