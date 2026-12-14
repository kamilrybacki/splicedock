// Composition-root helper: which indicator sources the guard may require right now.
// A feed without credentials (urlhaus with no Auth-Key) is not required — same as when the feed
// was skipped at boot — so an unconfigured optional feed never holds every remote MCP proxy.

export interface SourceRequirementDeps {
  /** Config-listed sources plus every feed provider's source. */
  readonly indicatorSources: readonly string[];
  readonly feedSources: readonly string[];
  readonly configured: (source: string) => Promise<boolean>;
  readonly feedEnabled: (source: string) => Promise<boolean>;
}

export interface SourceRequirements {
  /** Sources whose snapshot the guard requires now (a configured, enabled feed or a non-feed source). */
  active(): Promise<readonly string[]>;
  /** False when nothing could ever supply a snapshot: the gate then behaves as off. */
  anyRequirable(): Promise<boolean>;
}

export function createSourceRequirements(d: SourceRequirementDeps): SourceRequirements {
  const feeds = new Set(d.feedSources);
  return {
    async active() {
      const out: string[] = [];
      for (const s of d.indicatorSources) {
        if (!feeds.has(s) || ((await d.configured(s)) && (await d.feedEnabled(s)))) out.push(s);
      }
      return out;
    },
    async anyRequirable() {
      for (const s of d.indicatorSources) if (!feeds.has(s) || (await d.configured(s))) return true;
      return false;
    },
  };
}
