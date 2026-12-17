// Composition helper for discovery hints (ADR 0019): connects the skill
// registry, tool registry, runtime flags and usage stats to one port.

import { SKILLS_DISCOVERY_HINTS } from '../../runtime-settings/index.js';
import type { MetricsPort } from '../../../contracts/outbound/metrics.js';
import type { SkillRegistry } from '../registry.js';

import { SkillHintIndex } from './index.js';
import { createSkillHints, type SkillHintsPort } from './service.js';
import { hintSettings, type SkillHintsSettings } from './types.js';

export interface DiscoveryHintsDeps {
  readonly skills: SkillRegistry;
  readonly toolNames: () => readonly string[];
  readonly flags: { isEnabled(key: string): Promise<boolean> };
  readonly config?: Parameters<typeof hintSettings>[0];
  /** Upstream skill namespaces: third-party content, never eligible for descriptions or links. */
  readonly upstreamNames: readonly string[];
  readonly usage?: { stats(): Promise<ReadonlyMap<string, { readonly reads24h: number }>> };
  readonly metrics?: Partial<Pick<MetricsPort, 'skillHints'>>;
}

export interface DiscoveryHints {
  readonly port: SkillHintsPort;
  readonly index: SkillHintIndex;
  readonly settings: SkillHintsSettings;
}

/** Builds and starts the index. The toggle is read per request, so building is always safe. */
export function createDiscoveryHints(deps: DiscoveryHintsDeps): DiscoveryHints {
  const settings = hintSettings(deps.config);
  const index = new SkillHintIndex({
    source: {
      servedSkills: () => deps.skills.servedSkills(),
      readSkillMd: (uri) => deps.skills.readSkillMarkdown(uri),
      onCatalogChanged: (listener) => deps.skills.onCatalogChanged(listener),
    },
    toolNames: deps.toolNames,
    settings,
    untrustedNamespaces: deps.upstreamNames,
  });
  index.start();
  const port = createSkillHints({
    index,
    settings,
    flags: deps.flags,
    flagKey: SKILLS_DISCOVERY_HINTS,
    catalog: { list: (globs, cursor) => deps.skills.list(globs, cursor) },
    usage: deps.usage,
    metrics: deps.metrics,
  });
  return { port, index, settings };
}
