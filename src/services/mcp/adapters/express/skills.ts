// Spec-native handlers for the MCP Skills extension (SEP-2640 / ADR 0012).
//
// Skills are ordinary resources under `skill://`, so `resources/list` and
// `resources/read` are served as spec methods. The extension methods
// (`skills/list`, `skills/get`, `resources/directory/read`) are custom methods
// on the low-level v2 Server, registered with local zod params schemas. One
// Server serves both protocol eras (2025-era legacy and 2026-07-28 modern);
// Claude Code only sends `skills/list` on a 2026-07-28 connection.
//
// Every surface reads through the same SkillRegistry, passing the profile's
// skill globs, so gating and integrity checks cannot drift between them.

import { z } from 'zod';
import {
  ProtocolError,
  ProtocolErrorCode,
  type Resource,
  type Server,
} from '@modelcontextprotocol/server';
import {
  SKILL_FILE_NAME,
  SkillIntegrityError,
  SkillInvalidCursorError,
  SkillNotFoundError,
  SkillRegistryNotReadyError,
  mimeTypeForPath,
  parseSkillUri,
  type Skill,
  type SkillDirectoryPage,
  type SkillFileData,
  type SkillListPage,
  type SkillRegistry,
  type SkillResource,
} from '../../../skills/base.js';
import type { SkillReadOutcome } from '../../../skills/usage.js';
import { logger } from '../../../../common/logger.js';

/** The extension id, advertised under `capabilities.extensions` (SEP-2640) and `capabilities.experimental` (earlier draft). */
export const SKILLS_EXTENSION_ID = 'io.modelcontextprotocol/skills';

/** `directoryRead: true` because this adapter always registers the handler. */
export const SKILLS_CAPABILITY = { directoryRead: true } as const;

/**
 * The subset of SkillRegistry every surface uses. Structural on purpose: a
 * real registry satisfies it, and a test can substitute a fake catalog.
 */
export type SkillCatalog = Pick<
  SkillRegistry,
  'ttlMs' | 'list' | 'get' | 'readFile' | 'listDirectory'
>;

// Params schemas for the custom methods. `_meta` and other envelope keys the
// 2026-07-28 era adds must pass through, so the objects are loose.
const listSkillsParamsSchema = z.looseObject({ cursor: z.string().optional() }).optional();
const getSkillParamsSchema = z.looseObject({ uri: z.string() });
const readDirectoryParamsSchema = z.looseObject({ uri: z.string(), cursor: z.string().optional() });

/** Non-`text/*` MIME types that are still safe to return as UTF-8 text. */
const TEXT_MIME_TYPES = new Set([
  'application/json',
  'application/yaml',
  'application/toml',
  'application/xml',
  'application/x-sh',
  'image/svg+xml',
]);

function isTextMimeType(mimeType: string): boolean {
  return mimeType.startsWith('text/') || TEXT_MIME_TYPES.has(mimeType);
}

function invalidParams(message: string): ProtocolError {
  return new ProtocolError(ProtocolErrorCode.InvalidParams, message);
}

/** Map a skills-core error to JSON-RPC. Unknown/ungated is always -32602. */
function toMcpError(error: unknown, uri: string): unknown {
  if (error instanceof SkillNotFoundError) return invalidParams(`unknown skill or resource: ${uri}`);
  if (error instanceof SkillInvalidCursorError) return invalidParams(error.message);
  if (error instanceof SkillIntegrityError) return new ProtocolError(ProtocolErrorCode.InternalError, error.message);
  if (error instanceof SkillRegistryNotReadyError) return new ProtocolError(ProtocolErrorCode.InternalError, error.message);
  return error;
}

/** One MCP Resource for a manifest entry; SKILL.md carries its frontmatter. */
function resourceFor(skill: Skill, entry: SkillResource): Resource {
  const path = parseSkillUri(entry.uri) ?? entry.uri;
  if (entry.uri === skill.uri) {
    return {
      uri: entry.uri,
      name: skill.frontmatter.name,
      description: skill.frontmatter.description,
      mimeType: mimeTypeForPath(SKILL_FILE_NAME),
      size: entry.size,
    };
  }
  return {
    uri: entry.uri,
    name: path.split('/').pop() ?? entry.uri,
    mimeType: mimeTypeForPath(path),
    size: entry.size,
  };
}

/** Skill directory path encoded in a SKILL.md URI, or undefined for a bad URI. */
export function skillPathOf(uri: string): string | undefined {
  const decoded = parseSkillUri(uri);
  if (decoded === undefined) return undefined;
  const suffix = `/${SKILL_FILE_NAME}`;
  return decoded.endsWith(suffix) ? decoded.slice(0, -suffix.length) : decoded;
}

/** Where `resources/read` outcomes are counted; the caller binds the profile. */
export interface SkillUsageSink {
  record(read: { skill: string | undefined; outcome: SkillReadOutcome }): void;
}

/** Usage outcome for a failed skill read (shared with the skills__* tools). */
export function outcomeOf(error: unknown): SkillReadOutcome {
  if (error instanceof SkillIntegrityError) return 'integrity';
  if (error instanceof SkillRegistryNotReadyError) return 'not_ready';
  return 'not_found';
}

/**
 * Find the longest visible skill whose path contains `uri`. A skill's own
 * SKILL.md and every supporting file resolve this way; a URI matching no
 * visible skill is not found.
 */
function findOwningSkill(
  catalog: SkillCatalog,
  profileGlobs: readonly string[],
  uri: string,
): { skill: Skill; file: string } | undefined {
  const target = parseSkillUri(uri);
  if (target === undefined) return undefined;

  let best: { skill: Skill; file: string; pathLength: number } | undefined;
  let cursor: string | undefined;
  do {
    const page = catalog.list(profileGlobs, cursor);
    for (const skill of page.skills) {
      const path = skillPathOf(skill.uri);
      if (path === undefined) continue;
      if (target !== path && !target.startsWith(`${path}/`)) continue;
      if (best && path.length <= best.pathLength) continue;
      best = { skill, file: target.slice(path.length + 1), pathLength: path.length };
    }
    cursor = page.nextCursor;
  } while (cursor !== undefined);

  return best === undefined ? undefined : { skill: best.skill, file: best.file };
}

/**
 * Register every skills surface on one per-connection Server. The caller only
 * invokes this when a registry was injected, so capabilities stay unchanged
 * otherwise.
 */
export function registerSkillHandlers(
  server: Server,
  catalog: SkillCatalog,
  profileGlobs: readonly string[],
  usage?: SkillUsageSink,
): void {
  const count = (skill: string | undefined, outcome: SkillReadOutcome): void => {
    try {
      usage?.record({ skill, outcome });
    } catch (error) {
      // Usage accounting must never break a skill read.
      logger.warn('skill usage record failed', { error: error instanceof Error ? error.message : String(error) });
    }
  };
  const cache = { ttlMs: catalog.ttlMs, cacheScope: 'private' as const };

  server.setRequestHandler('resources/list', async (request) => {
    try {
      const page: SkillListPage = catalog.list(profileGlobs, request.params?.cursor);
      const resources = page.skills.flatMap((skill) => skill.resources.map((entry) => resourceFor(skill, entry)));
      return page.nextCursor === undefined ? { resources } : { resources, nextCursor: page.nextCursor };
    } catch (error) {
      throw toMcpError(error, request.params?.cursor ?? '');
    }
  });

  server.setRequestHandler('resources/read', async (request) => {
    const uri = request.params.uri;
    let skill: string | undefined;
    try {
      const owner = findOwningSkill(catalog, profileGlobs, uri);
      if (!owner) throw new SkillNotFoundError(uri);
      skill = skillPathOf(owner.skill.uri);
      const data: SkillFileData = await catalog.readFile(owner.skill.uri, owner.file, profileGlobs);
      const contents = isTextMimeType(data.mimeType)
        ? [{ uri, mimeType: data.mimeType, text: new TextDecoder().decode(data.bytes) }]
        : [{ uri, mimeType: data.mimeType, blob: Buffer.from(data.bytes).toString('base64') }];
      // Only a skill's own SKILL.md counts as a use; supporting files do not.
      if (owner.file === SKILL_FILE_NAME) count(skill, 'ok');
      return { contents };
    } catch (error) {
      count(skill, outcomeOf(error));
      throw toMcpError(error, uri);
    }
  });

  server.setRequestHandler('skills/list', { params: listSkillsParamsSchema }, async (params) => {
    try {
      const page = catalog.list(profileGlobs, params?.cursor);
      return {
        resultType: 'complete' as const,
        skills: page.skills,
        ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
        ...cache,
      };
    } catch (error) {
      throw toMcpError(error, params?.cursor ?? '');
    }
  });

  server.setRequestHandler('skills/get', { params: getSkillParamsSchema }, async (params) => {
    const uri = params.uri;
    try {
      return { resultType: 'complete' as const, skill: catalog.get(uri, profileGlobs), ...cache };
    } catch (error) {
      throw toMcpError(error, uri);
    }
  });

  server.setRequestHandler('resources/directory/read', { params: readDirectoryParamsSchema }, async (params) => {
    const uri = params.uri;
    try {
      const page: SkillDirectoryPage = await catalog.listDirectory(uri, profileGlobs, params.cursor);
      return {
        resultType: 'complete' as const,
        resources: page.resources,
        ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
        ...cache,
      };
    } catch (error) {
      throw toMcpError(error, uri);
    }
  });
}
