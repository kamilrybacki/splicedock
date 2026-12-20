// Builtin fallback for the Skills extension (SEP-2640): clients that consume
// tools only still need to discover and read skills. `skills__list` and
// `skills__get` return the same catalog data the resource path serves, through
// the same SkillRegistry core, so profile gating, limits and integrity checks
// have one implementation. `skills__read` and `skills__bundle` add lossless
// (base64) access to single files and to a whole skill; both are read-only and
// go through the registry's atomic, manifest-bound readers. Registration is
// optional: without a registry (or a skill source) none of the tools exists.

import type { CompatibilityCallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { currentCaller } from '../../../../../common/request/context.js';
import {
  SKILL_FILE_NAME,
  SkillChangedError,
  SkillError,
  SkillNotFoundError,
  SkillRegistry,
  SkillResponseTooLargeError,
  parseSkillUri,
  type Skill,
  type SkillManifest,
  type SkillManifestFile,
} from '../../../../skills/base.js';
import {
  registerBuiltinTool,
  unregisterBuiltinTool,
  type BuiltinProfileAccess,
  type BuiltinTool,
} from './builtin.js';
import { logger } from '../../../../../common/logger.js';
import type { SkillReadEvent, SkillReadOutcome } from '../../../../skills/usage.js';
import { outcomeOf, skillPathOf } from '../skills.js';

export const SKILLS_LIST_TOOL = 'skills__list';
export const SKILLS_GET_TOOL = 'skills__get';
export const SKILLS_READ_TOOL = 'skills__read';
export const SKILLS_BUNDLE_TOOL = 'skills__bundle';

/**
 * Default cap on a `skills__read` / `skills__bundle` response (`skills.maxResponseBytes`).
 * It counts what goes on the wire: the UTF-8 bytes of the serialized tool result
 * (base64 overhead and the JSON string escaping of the body included) plus
 * {@link JSON_RPC_RESERVE_BYTES} for the JSON-RPC wrapper around it.
 */
export const DEFAULT_MAX_RESPONSE_BYTES = 1024 * 1024;

/**
 * Fixed allowance for `{"jsonrpc":"2.0","id":...,"result":...}` around the tool
 * result. The id is chosen by the client, so this is a generous constant (the
 * wrapper itself is ~40 bytes), not a measurement.
 */
export const JSON_RPC_RESERVE_BYTES = 512;
const MAX_URI_LENGTH = 4096;
const MAX_NAME_LENGTH = 256;

/** Globs matched against a skill path, name and URI for one caller profile. */
export type SkillProfileGlobs = (profile: string | undefined) => readonly string[] | undefined;

export interface SkillsBuiltinAccess {
  readonly registry: SkillRegistry;
  /**
   * Per-profile skill globs (ADR 0012). Absent means the catalog is served
   * ungated; returning undefined means the profile may see no skills.
   */
  readonly profileGlobs?: SkillProfileGlobs;
  /**
   * Cap on a `skills__read` / `skills__bundle` response in UTF-8 bytes on the
   * wire (see {@link DEFAULT_MAX_RESPONSE_BYTES}); `skills.maxResponseBytes`.
   */
  readonly maxResponseBytes?: number;
  /**
   * Where skill uses are counted (`splicedock_skill_reads_total`, via="tool").
   * A use is a read of a skill's SKILL.md: `skills__get`, `skills__read` of
   * SKILL.md, or `skills__bundle`; supporting files alone do not count.
   */
  readonly usage?: { record(event: SkillReadEvent): void };
}

/** Count one skill read; accounting failures never break the tool call. */
function recordRead(access: SkillsBuiltinAccess, skillUri: string | undefined, outcome: SkillReadOutcome): void {
  if (!access.usage) return;
  try {
    access.usage.record({
      skill: skillUri === undefined ? undefined : skillPathOf(skillUri),
      profile: currentCaller()?.profile ?? 'unknown',
      outcome,
      via: 'tool',
    });
  } catch (error) {
    logger.warn('skill usage record failed', { error: error instanceof Error ? error.message : String(error) });
  }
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
  if (error instanceof SkillChangedError) return errorText(error.message);
  if (error instanceof SkillError) return errorText(error.message);
  return errorText('skills are unavailable');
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
    description:
      'Read one skill: its SKILL.md text, frontmatter and complete file manifest. Pass its SKILL.md uri, or its name as skills__list and tool hints show it.',
    // Flat on purpose: some clients reject a top-level anyOf/oneOf, so "exactly
    // one of uri or name" is checked in the handler.
    inputSchema: {
      type: 'object',
      properties: {
        uri: { type: 'string', minLength: 1, maxLength: MAX_URI_LENGTH },
        name: { type: 'string', minLength: 1, maxLength: MAX_NAME_LENGTH },
      },
      additionalProperties: false,
    },
  };
  return {
    def,
    listPosition: 'tail',
    availableFor: (access) => skillsToolAvailable(SKILLS_GET_TOOL, access),
    async call(args) {
      const target = getTarget(args);
      if ('error' in target) return errorText(target.error);
      try {
        const uri = target.uri ?? uriForName(access, target.name);
        if (typeof uri !== 'string') return uri;
        // SKILL.md and bundleDigest come from one snapshot of the manifest.
        const { skill, bundleDigest, bytes } = await access.registry.bundles().readDocument(uri, globsFor(access));
        recordRead(access, skill.uri, 'ok');
        return text(
          JSON.stringify({
            uri: skill.uri,
            name: skill.frontmatter.name,
            description: skill.frontmatter.description,
            content: new TextDecoder().decode(bytes),
            frontmatter: skill.frontmatter,
            resources: skill.resources,
            bundleDigest,
          }),
        );
      } catch (error) {
        recordRead(access, undefined, outcomeOf(error));
        return errorFor(error);
      }
    },
  };
}

/** Exactly one of `uri` or `name`, each a non-empty bounded string. */
function getTarget(args: Record<string, unknown>): { uri: string; name?: undefined } | { uri?: undefined; name: string } | { error: string } {
  const hasUri = args.uri !== undefined;
  const hasName = args.name !== undefined;
  if (hasUri === hasName) return { error: 'invalid input: pass exactly one of uri or name' };
  if (hasUri) {
    const uri = uriArg(args);
    return uri === undefined ? { error: 'invalid input: uri must be a non-empty string' } : { uri };
  }
  const name = args.name;
  return typeof name === 'string' && name.length > 0 && name.length <= MAX_NAME_LENGTH
    ? { name }
    : { error: 'invalid input: name must be a non-empty string' };
}

/**
 * The SKILL.md uri of the one skill with this name that the profile may read,
 * or an error result. A name the profile cannot see gets the same answer as a
 * name that does not exist; a name shared by several visible skills lists their
 * uris so the caller can choose.
 */
function uriForName(access: SkillsBuiltinAccess, name: string): string | CompatibilityCallToolResult {
  const matches = listAll(access).filter((skill) => skill.frontmatter.name === name);
  const [only, ...others] = matches;
  if (only === undefined) return errorText('unknown skill or resource');
  if (others.length > 0) {
    return errorText(`ambiguous skill name; pass one of these uris: ${matches.map((skill) => skill.uri).join(', ')}`);
  }
  return only.uri;
}

/** True when `uri` names a SKILL.md (a skill use), not a supporting file. */
function isSkillDocumentUri(uri: string): boolean {
  const path = parseSkillUri(uri);
  return path !== undefined && (path === SKILL_FILE_NAME || path.endsWith(`/${SKILL_FILE_NAME}`));
}

function uriArg(args: Record<string, unknown>): string | undefined {
  const uri = args.uri;
  return typeof uri === 'string' && uri.length > 0 && uri.length <= MAX_URI_LENGTH ? uri : undefined;
}

function maxBytes(access: SkillsBuiltinAccess): number {
  const limit = access.maxResponseBytes;
  return typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 ? limit : DEFAULT_MAX_RESPONSE_BYTES;
}

const base64Length = (size: number): number => Math.ceil(size / 3) * 4;
const utf8Length = (value: string): number => Buffer.byteLength(value, 'utf8');

/**
 * Bytes this body costs on the wire: the tool result as serialized (the body is a
 * JSON string inside it, so its quotes and backslashes are escaped again) plus
 * the JSON-RPC wrapper allowance. Base64 content has no escapes, so the cost of a
 * body with file content is the cost of the body without it plus the base64 length.
 */
export function wireSize(body: string): number {
  return utf8Length(JSON.stringify(text(body))) + JSON_RPC_RESERVE_BYTES;
}

/** Per-file metadata in the shape both tools return; `content` is added by the caller. */
function fileMeta(file: SkillManifestFile): Record<string, unknown> {
  return { path: file.path, uri: file.uri, mimeType: file.mimeType, size: file.size, digest: file.digest, encoding: 'base64' };
}

function tooLarge(uri: string, encoded: number, limit: number, advice: string): SkillResponseTooLargeError {
  return new SkillResponseTooLargeError(
    uri,
    encoded,
    limit,
    `response too large: ${encoded} bytes encoded, limit ${limit}. ${advice}`,
  );
}

/** Exact wire size of a bundle response: base64 has no JSON escapes, so it is arithmetic. */
function bundleResponseSize(manifest: SkillManifest, envelope: Record<string, unknown>): number {
  const skeleton = { ...envelope, files: manifest.files.map((file) => ({ ...fileMeta(file), content: '' })) };
  return wireSize(JSON.stringify(skeleton)) + manifest.files.reduce((sum, file) => sum + base64Length(file.size), 0);
}

function skillsReadTool(access: SkillsBuiltinAccess): BuiltinTool {
  const def: Tool = {
    name: SKILLS_READ_TOOL,
    description:
      'Read one file of a skill by its resource uri from the skill manifest (skills__get "resources"). Returns metadata, the manifest bundleDigest and the exact bytes base64-encoded.',
    inputSchema: {
      type: 'object',
      properties: { uri: { type: 'string', minLength: 1, maxLength: MAX_URI_LENGTH } },
      required: ['uri'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  };
  return {
    def,
    listPosition: 'tail',
    availableFor: (access) => skillsToolAvailable(SKILLS_READ_TOOL, access),
    async call(args) {
      const uri = uriArg(args);
      if (uri === undefined) return errorText('invalid input: uri is required');
      const limit = maxBytes(access);
      const advice =
        'This file cannot be returned through tools; read it with resources/read on its skill:// uri if your client supports it.';
      try {
        const { skill, bundleDigest, file } = await access.registry.bundles().readResource(uri, globsFor(access), {
          // Nothing is read when the content alone cannot fit.
          precheck: (entry) => {
            const floor = base64Length(entry.size) + JSON_RPC_RESERVE_BYTES;
            if (floor > limit) throw tooLarge(entry.uri, floor, limit, advice);
          },
        });
        const body = JSON.stringify({
          uri: file.uri,
          skill: { uri: skill.uri, name: skill.frontmatter.name },
          ...fileMeta(file),
          bundleDigest,
          content: Buffer.from(file.bytes).toString('base64'),
        });
        const size = wireSize(body);
        if (size > limit) throw tooLarge(file.uri, size, limit, advice);
        // Only a skill's own SKILL.md counts as a use; supporting files do not.
        if (file.uri === skill.uri) recordRead(access, skill.uri, 'ok');
        return text(body);
      } catch (error) {
        if (isSkillDocumentUri(uri)) recordRead(access, undefined, outcomeOf(error));
        return errorFor(error);
      }
    },
  };
}

function skillsBundleTool(access: SkillsBuiltinAccess): BuiltinTool {
  const def: Tool = {
    name: SKILLS_BUNDLE_TOOL,
    description:
      'Fetch every file of one skill (by its SKILL.md uri) in one call: per-file metadata, base64 content and the bundleDigest of the whole manifest. Fails explicitly when the encoded response exceeds the size limit; then use skills__get for the manifest and skills__read per file.',
    inputSchema: {
      type: 'object',
      properties: { uri: { type: 'string', minLength: 1, maxLength: MAX_URI_LENGTH } },
      required: ['uri'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  };
  return {
    def,
    listPosition: 'tail',
    availableFor: (access) => skillsToolAvailable(SKILLS_BUNDLE_TOOL, access),
    async call(args) {
      const uri = uriArg(args);
      if (uri === undefined) return errorText('invalid input: uri is required');
      const limit = maxBytes(access);
      const advice = 'Fetch the manifest with skills__get and read the files one at a time with skills__read.';
      try {
        const bundle = await access.registry.bundles().readBundle(uri, globsFor(access), {
          // Exact size from the manifest, before any file is read.
          precheck: (manifest) => {
            const size = bundleResponseSize(manifest, bundleEnvelope(manifest.skill, manifest.bundleDigest, manifest));
            if (size > limit) throw tooLarge(manifest.skill.uri, size, limit, advice);
          },
        });
        const body = JSON.stringify({
          ...bundleEnvelope(bundle.skill, bundle.bundleDigest, bundle),
          files: bundle.files.map((file) => ({ ...fileMeta(file), content: Buffer.from(file.bytes).toString('base64') })),
        });
        const size = wireSize(body);
        if (size > limit) throw tooLarge(bundle.skill.uri, size, limit, advice);
        recordRead(access, bundle.skill.uri, 'ok');
        return text(body);
      } catch (error) {
        recordRead(access, undefined, outcomeOf(error));
        return errorFor(error);
      }
    },
  };
}

function bundleEnvelope(
  skill: Skill,
  bundleDigest: string,
  totals: { readonly files: readonly unknown[]; readonly totalBytes: number },
): Record<string, unknown> {
  return {
    uri: skill.uri,
    name: skill.frontmatter.name,
    bundleDigest,
    fileCount: totals.files.length,
    totalBytes: totals.totalBytes,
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
    unregisterBuiltinTool(SKILLS_READ_TOOL);
    unregisterBuiltinTool(SKILLS_BUNDLE_TOOL);
    return;
  }
  registerBuiltinTool(skillsListTool(access));
  registerBuiltinTool(skillsGetTool(access));
  registerBuiltinTool(skillsReadTool(access));
  registerBuiltinTool(skillsBundleTool(access));
}
