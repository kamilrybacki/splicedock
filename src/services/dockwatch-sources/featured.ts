// Threat sources that ship with the gateway and have a card of their own in the admin UI (ADR 0020).
// Each is off until an operator switches it on, and optional like every custom source: a list that is
// gone or empty holds nothing back. Its definition belongs to the release, so nobody can save another
// one under its id.

import type { DockwatchSourcesRepository } from '../../contracts/outbound/dockwatch-sources.js';
import type { SourceDefinition } from './definition.js';

export interface FeaturedSource {
  readonly definition: SourceDefinition;
  /** What the list holds and what the gateway looks up in it. */
  readonly about: string;
  /** Who is behind the list, and what switching it on does. */
  readonly note: string;
  readonly homepage: string;
}

/** Author of the versions that the gateway saves itself. */
export const FEATURED_AUTHOR = 'splicedock';

// Repositories and marketplace listings are stored as packages too: `github:owner/name`, `clawhub:owner/name`.
const MISWIRES_PROCESSOR = `export function process(row: any) {
  const info = row && row.database_specific;
  const source = info && info.source;
  if (!source || row.withdrawn) return [];
  const listed = (kind: string, value: string, sure = true) => ({ kind, value, label: sure ? 'malicious' : 'suspicious' });

  if (source.type === 'package') {
    const ecosystem = source.ecosystem.toLowerCase();
    // PyPI reads Some_Name and some.name as some-name.
    const name = ecosystem === 'pypi' ? source.name.toLowerCase().replace(/[-_.]+/g, '-') : source.name;
    const versions = source.versions.slice(0, 250).map((version: string) => listed('package', ecosystem + ':' + name + '@' + version));
    // Somebody added code to single releases of a real project. Its name alone says nothing.
    const altered = (info.concealment || []).includes('changed-after-publication');
    return altered ? versions : [...versions, listed('package', ecosystem + ':' + name, false)];
  }
  if (source.type === 'git') {
    const [, owner, name] = /^https:\\/\\/github\\.com\\/([^/]+)\\/([^/]+?)(?:\\.git)?\\/?$/i.exec(source.repo) || [];
    // One directory, or a repository that was repaired: the rest of it can be fine.
    return name ? [listed('package', 'github:' + (owner + '/' + name).toLowerCase(), !source.path && !source.fixed_commit)] : [];
  }
  if (source.type === 'marketplace') return [listed('package', source.marketplace + ':' + source.name.toLowerCase())];
  if (source.type === 'website' || source.type === 'endpoint') {
    const url = new URL(source.url);
    // A longer path often means that many people share the host.
    return /^\\/(?:mcp|sse)?\\/?$/.test(url.pathname) ? [listed('host', url.hostname)] : [];
  }
  return [];
}`;

export const FEATURED_SOURCES: readonly FeaturedSource[] = [
  {
    about: 'An open list of malicious agent skills and MCP servers, each with a public report. Guard looks up your MCP servers in it, and the packages, repositories and sites that your skills mention.',
    note: 'Made by the author of Splicedock. While it is on, the gateway downloads one public file from miswires.fyi every hour. It sends nothing about your servers or skills.',
    homepage: 'https://miswires.fyi',
    definition: {
      apiVersion: 'dockwatch.splicedock/v1',
      id: 'miswires',
      title: 'Miswires',
      category: 'feed',
      fetch: {
        url: 'https://miswires.fyi/v1/all.ndjson',
        secretHeader: 'Authorization',
        intervalMs: 3_600_000,
        maxAgeMs: 86_400_000,
        timeoutMs: 30_000,
        maxBytes: 16 * 1024 * 1024,
      },
      parser: { type: 'jsonl' },
      defaultLabel: 'malicious',
      process: { language: 'ts', source: MISWIRES_PROCESSOR },
    },
  },
];

export function featuredSource(id: string): FeaturedSource | undefined {
  return FEATURED_SOURCES.find((source) => source.definition.id === id);
}

type Versions = Pick<DockwatchSourcesRepository, 'listVersions' | 'saveVersion' | 'activate'>;

/** Activates the definition of this release. A version is added only when the newest one is another definition. */
export async function activateFeatured(repo: Versions, { definition }: FeaturedSource, now: number): Promise<void> {
  const json = JSON.stringify(definition);
  const [newest] = await repo.listVersions(definition.id, 1);
  const version = newest?.definitionJson === json ? newest.version : await repo.saveVersion(definition.id, json, FEATURED_AUTHOR, now);
  await repo.activate(definition.id, version, now);
}

/**
 * Gives every featured source that is on the definition of this release. Its mode stays. A source with
 * the same id that somebody added before it was built in keeps the definition of that person.
 */
export async function updateFeatured(
  repo: Versions & Pick<DockwatchSourcesRepository, 'getState' | 'getVersion'>,
  now: number,
): Promise<readonly string[]> {
  const updated: string[] = [];
  for (const source of FEATURED_SOURCES) {
    const { id } = source.definition;
    const active = (await repo.getState(id))?.activeVersion ?? null;
    const version = active === null ? null : await repo.getVersion(id, active);
    if (version?.createdBy !== FEATURED_AUTHOR || version.definitionJson === JSON.stringify(source.definition)) continue;
    await activateFeatured(repo, source, now);
    updated.push(id);
  }
  return updated;
}
