// Outbound port for reading skills from an upstream MCP server (SEP-2640,
// extension `io.modelcontextprotocol/skills`). Deliberately SDK-free: the MCP
// adapter implements it, and the service core and test fakes depend only on
// these plain types.

/** The extension id advertised under `capabilities.experimental`. */
export const SKILLS_EXTENSION_ID = 'io.modelcontextprotocol/skills';

/** One resource an upstream skill advertises. Only the URI is trusted. */
export interface UpstreamSkillResource {
  /** `skill://<path>/<file>` as advertised by the upstream. */
  uri: string;
}

/**
 * A skill as advertised by an upstream MCP server. Upstream-declared digests
 * and sizes are deliberately absent: the consumer fetches every byte and
 * computes them itself, so nothing the upstream claims is trusted.
 */
export interface UpstreamSkillSummary {
  /** URI of the skill's SKILL.md, e.g. `skill://acme/refunds/SKILL.md`. */
  uri: string;
  /** Every resource URI the upstream lists for this skill, SKILL.md included. */
  resources: readonly UpstreamSkillResource[];
}

/** Reads skills from one upstream MCP server. */
export interface UpstreamSkillClient {
  /** Whether the upstream advertised the skills extension when it connected. */
  supportsSkills(): boolean;
  /** List every skill the upstream serves; empty when it is unsupported. */
  listSkills(): Promise<readonly UpstreamSkillSummary[]>;
  /** Read one advertised resource by its `skill://` URI. */
  readSkillFile(uri: string): Promise<Uint8Array>;
}

/** Builds a skill client for one configured upstream, keyed by upstream name. */
export type UpstreamSkillClientFactory = (upstreamName: string) => UpstreamSkillClient;

/** An upstream skills request failed. The adapter never swallows it silently. */
export class UpstreamSkillsError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'UpstreamSkillsError';
  }
}
