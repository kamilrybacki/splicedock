// Persistence port for what happens after text from outside (ADR 0024). Dialect-neutral; implemented in database/adapters.

/** A tool of an MCP server, and whether it changes something. */
export interface KnownTool {
  readonly name: string;
  /** Of its whole definition. Another one has to be looked at again. */
  readonly digest: string;
  readonly changes: boolean;
  /** A person has said so, or has approved the server with this answer. */
  readonly approved: boolean;
  /** What the network makes of it, from 0 to 1. Absent while nothing could look at it. */
  readonly chance?: number;
  /** It looks so much like a change that it is worth a look if the tool says that it only reads. */
  readonly surely?: true;
  /** What the tool says about itself, with its hint `readOnlyHint`. */
  readonly says?: 'reads' | 'changes';
}

export interface KnownServer {
  /** The same as in a review: `mcp_proxy:<name>`. */
  readonly subjectKey: string;
  /** The version that the tools belong to. */
  readonly subjectDigest: string;
  /** Another address is another server, whatever its name. */
  readonly address: string;
  readonly tools: readonly KnownTool[];
  /** Whether it returns text that others have written. Null while nobody has said. */
  readonly outsideText: boolean | null;
  /** When a person has last said something about it. Before that, when it was first seen. */
  readonly updatedAt: number;
  readonly updatedBy: string | null;
  /** Counts its changes. */
  readonly revision: number;
}

export interface CallerKey {
  readonly profile: string;
  readonly agent: string;
  readonly tokenId: string;
}

/** Text from outside that a caller has got. */
export interface Mark {
  /** The server, namespace or command that it came from last. */
  readonly source: string;
  readonly expiresAt: number;
}

/**
 * What became of a call that changes something after such a text. `counted`: it ran, and would have waited. `held`: it waited for a
 * person. `script`: it ran in a script of Code Mode that had read the text itself.
 */
export type ChangeKind = 'counted' | 'held' | 'script';

export interface ChangeCount {
  /** Days since 1970, in UTC. */
  readonly day: number;
  readonly source: string;
  readonly tool: string;
  readonly kind: ChangeKind;
  readonly calls: number;
}

export interface OutsideTextRepository {
  server(subjectKey: string): Promise<KnownServer | null>;
  servers(): Promise<readonly KnownServer[]>;
  /** Only the answer, because it is needed for each result. */
  bringsOutsideText(subjectKey: string): Promise<boolean | null>;
  /** Writes a server unless somebody else has since this one was read. Without a server before it, `revision` is 0. */
  saveServer(server: KnownServer): Promise<boolean>;
  mark(caller: CallerKey, mark: Mark): Promise<void>;
  /** The mark of a caller, if it still counts. */
  marked(caller: CallerKey, now: number): Promise<Mark | null>;
  /** Counts a call. What is older than `keepSince` goes. */
  count(change: Omit<ChangeCount, 'calls'>, keepSince: number): Promise<void>;
  counts(since: number): Promise<readonly ChangeCount[]>;
}
