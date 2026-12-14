// Composition-root helper: which indicator sources the guard may require right now.
// A source the operator lists in `indicator_sources` is ALWAYS required (a missing key, a deleted
// key, a rotated admin token or an unreadable settings store must hold, never silently disable).
// Only an implicit requirement (a feed we run but the operator did not list) is conditional on
// the feed having a credential, so an optional unconfigured feed never holds every remote MCP proxy.

export interface SourceRequirementDeps {
  /** Sources the operator listed in `mcp_guard.indicator_sources`. */
  readonly explicitSources: readonly string[];
  /** Every feed provider's source. */
  readonly feedSources: readonly string[];
  readonly configured: (source: string) => Promise<boolean>;
  readonly feedEnabled: (source: string) => Promise<boolean>;
}

export interface SourceRequirements {
  /** Sources whose snapshot the guard requires now. */
  active(): Promise<readonly string[]>;
  /** False when nothing could ever supply a snapshot: the gate then behaves as off. */
  anyRequirable(): Promise<boolean>;
}

export function createSourceRequirements(d: SourceRequirementDeps): SourceRequirements {
  const explicit = new Set(d.explicitSources);
  const feeds = new Set(d.feedSources);
  const all = [...new Set([...d.explicitSources, ...d.feedSources])];
  // A failing check never relaxes the requirement.
  const isConfigured = (s: string): Promise<boolean> => d.configured(s).catch(() => true);
  const isEnabled = (s: string): Promise<boolean> => d.feedEnabled(s).catch(() => true);
  const requirable = async (s: string): Promise<boolean> => !feeds.has(s) || explicit.has(s) || isConfigured(s);
  return {
    async active() {
      const out: string[] = [];
      for (const s of all) {
        if (!(await requirable(s))) continue;
        if (!feeds.has(s) || (await isEnabled(s))) out.push(s);
      }
      return out;
    },
    async anyRequirable() {
      for (const s of all) if (await requirable(s)) return true;
      return false;
    },
  };
}
