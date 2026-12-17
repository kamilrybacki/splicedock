import type { BuiltFeeds } from '../../src/dockwatch-feeds.js';
import type { FeedProvider } from '../../src/contracts/outbound/dockwatch/provider.js';

/** A BuiltFeeds whose every source is configured, with no secrets to redact. */
export function builtFeeds(providers: readonly FeedProvider[], secrets: readonly string[] = []): BuiltFeeds {
  return { providers, secrets, configured: async () => true };
}
