// MCP skill client (SEP-2640 / io.modelcontextprotocol/skills).
//
// Reads skills from an upstream MCP server through a host that owns the
// persistent, authenticated SDK session (the McpProxyDriver). The skill calls
// run outside the driver's Code Mode reviewed-call guard, so they cannot be
// mistaken for a replayed tool call.
//
// The extension is negotiated through `capabilities.extensions` (where SEP-2640
// puts it) or `capabilities.experimental` (older servers). When the server
// advertises it in neither, `listSkills()` returns an empty list and nothing
// is requested; an actual upstream failure is wrapped in a typed error
// so a caller can tell "no skills" apart from "the upstream is broken".

import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { ClientCapabilities, ServerCapabilities } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  SKILLS_EXTENSION_ID,
  UpstreamSkillsError,
  type UpstreamSkillClient,
  type UpstreamSkillSummary,
} from '../../../../contracts/outbound/upstreams/skills.js';
import { DEFAULT_MAX_PAGES } from './manifest.js';

/** The driver surface the skill client needs: a live client plus its capabilities. */
export interface McpSkillHost {
  getServerCapabilities(): ServerCapabilities | undefined;
  /** Run `fn` against the connected client, reconnecting on demand. */
  runWithClient<T>(fn: (client: Client) => Promise<T>): Promise<T>;
}

/**
 * Client capabilities that declare the skills extension to an upstream. Sent
 * under both `extensions` (SEP-2640) and `experimental` (older servers).
 */
export function skillsClientCapabilities(): ClientCapabilities {
  return {
    extensions: { [SKILLS_EXTENSION_ID]: {} },
    experimental: { [SKILLS_EXTENSION_ID]: {} },
  };
}

/** True when the server advertises the skills extension in either location. */
function advertisesSkills(capabilities: ServerCapabilities | undefined): boolean {
  return (
    capabilities?.extensions?.[SKILLS_EXTENSION_ID] !== undefined ||
    capabilities?.experimental?.[SKILLS_EXTENSION_ID] !== undefined
  );
}

const skillsListResultSchema = z.object({
  skills: z
    .array(
      z.object({
        uri: z.string(),
        resources: z.array(z.object({ uri: z.string() })).optional(),
      }),
    )
    .optional(),
  nextCursor: z.string().optional(),
});

export class McpUpstreamSkillClient implements UpstreamSkillClient {
  private supported = false;

  constructor(
    private readonly host: McpSkillHost,
    private readonly upstreamName: string,
  ) {}

  supportsSkills(): boolean {
    if (this.supported) return true;
    return advertisesSkills(this.host.getServerCapabilities());
  }

  async listSkills(): Promise<readonly UpstreamSkillSummary[]> {
    return this.guard('list skills', () =>
      this.host.runWithClient(async (client) => {
        if (!advertisesSkills(this.host.getServerCapabilities())) {
          this.supported = false;
          return [];
        }
        this.supported = true;

        const summaries: UpstreamSkillSummary[] = [];
        const asked = new Set<string | undefined>();
        let cursor: string | undefined;
        do {
          if (asked.has(cursor) || asked.size >= DEFAULT_MAX_PAGES) throw new Error('the list of skills has no end');
          asked.add(cursor);
          const page = await client.request(
            { method: 'skills/list', params: cursor === undefined ? {} : { cursor } },
            skillsListResultSchema,
          );
          for (const skill of page.skills ?? []) {
            summaries.push({
              uri: skill.uri,
              resources: (skill.resources ?? []).map((resource) => ({ uri: resource.uri })),
            });
          }
          cursor = page.nextCursor || undefined;
        } while (cursor !== undefined);

        return summaries;
      }),
    );
  }

  async readSkillFile(uri: string): Promise<Uint8Array> {
    return this.guard(`read ${uri}`, () =>
      this.host.runWithClient(async (client) => {
        const result = await client.readResource({ uri });
        const content = result.contents[0];
        if (content === undefined) throw new Error(`resources/read returned no content for ${uri}`);
        if ('text' in content) return new TextEncoder().encode(content.text);
        return new Uint8Array(Buffer.from(content.blob, 'base64'));
      }),
    );
  }

  private async guard<T>(operation: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof UpstreamSkillsError) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      throw new UpstreamSkillsError(`upstream '${this.upstreamName}' failed to ${operation}: ${detail}`, {
        cause: error,
      });
    }
  }
}

/** Build a skill client for one upstream driver. */
export function createUpstreamSkillClient(host: McpSkillHost, upstreamName: string): UpstreamSkillClient {
  return new McpUpstreamSkillClient(host, upstreamName);
}
