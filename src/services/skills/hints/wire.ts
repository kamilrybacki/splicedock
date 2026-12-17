// Composition helper for discovery hints (ADR 0019): connects the skill
// registry, tool registry, runtime flags and usage stats to one port.

import { SKILLS_DISCOVERY_HINTS } from '../../runtime-settings/index.js';
import type { MetricsPort } from '../../../contracts/outbound/metrics.js';
import type { SkillRegistry } from '../registry.js';

import { SkillHintIndex } from './index.js';
import { createSkillHints, skillLinks, type SkillHintsPort, type SkillLinkView } from './service.js';
import { hintSettings, type SkillHintsSettings } from './types.js';

export interface DiscoveryHintsDeps {
  readonly skills: SkillRegistry;
  readonly toolNames: () => readonly string[];
  /** The tool registry's revision; keys the snapshot cache. */
  readonly toolRevision?: () => number;
  readonly flags: { isEnabled(key: string): Promise<boolean> };
  readonly config?: Parameters<typeof hintSettings>[0];
  readonly usage?: { stats(): Promise<ReadonlyMap<string, { readonly reads24h: number }>> };
  readonly metrics?: Partial<Pick<MetricsPort, 'skillHints'>>;
}

export interface DiscoveryHints {
  readonly port: SkillHintsPort;
  readonly index: SkillHintIndex;
  readonly settings: SkillHintsSettings;
  /** Linked tools per skill path for the admin skills page; undefined while hints are off. */
  readonly links: () => Promise<ReadonlyMap<string, readonly SkillLinkView[]> | undefined>;
}

/** Creates and starts the index. The toggle is read per request; nothing is read until hints are on. */
export function createDiscoveryHints(deps: DiscoveryHintsDeps): DiscoveryHints {
  const settings = hintSettings(deps.config);
  const index = new SkillHintIndex({
    source: {
      servedSkills: () => deps.skills.servedSkills(),
      readSkillMd: (uri) => deps.skills.readSkillMarkdown(uri),
      onCatalogChanged: (listener) => deps.skills.onCatalogChanged(listener),
    },
    toolNames: deps.toolNames,
    toolRevision: deps.toolRevision,
    settings,
  });
  index.start();
  const port = createSkillHints({
    index,
    settings,
    flags: deps.flags,
    flagKey: SKILLS_DISCOVERY_HINTS,
    catalog: {
      visibleSkillRefs: (globs) => deps.skills.visibleSkillRefs(globs),
      admitsUri: (uri, globs) => deps.skills.admitsUri(uri, globs),
    },
    usage: deps.usage,
    metrics: deps.metrics,
  });
  return { port, index, settings, links: () => skillLinks(index, deps.flags, SKILLS_DISCOVERY_HINTS) };
}
