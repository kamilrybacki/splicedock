// Composite SkillSource: merge several sources into one, each optionally under
// a namespace segment. A namespaced child's entries gain a `<namespace>/` path
// prefix; a null namespace is a passthrough whose paths are served unchanged.
// Reads route back to the owning child by that prefix, else to the passthrough.
//
// The composite is pure: it only calls the SkillSource port, never the
// filesystem, and never mutates the children or the entries they return.

import {
  SkillNotFoundError,
  type SkillSource,
  type SkillSourceDirEntry,
  type SkillSourceEntry,
  type SkillSourceScanOptions,
} from './types.js';
import { isSafeChildName } from './paths.js';

/** One source composed into the composite. */
export interface CompositeSkillSourceChild {
  /** Single path segment prefixed onto every entry; `null` means passthrough. */
  namespace: string | null;
  source: SkillSource;
  /** Human-readable name passed to `onError` when this child fails. */
  label: string;
}

const SEPARATOR = '/';

function assertNamespace(namespace: string | null, label: string): void {
  if (namespace !== null && !isSafeChildName(namespace)) {
    throw new RangeError(`invalid skill source namespace for '${label}': ${JSON.stringify(namespace)}`);
  }
}

function prefixPath(namespace: string | null, path: string): string {
  return namespace === null ? path : `${namespace}${SEPARATOR}${path}`;
}

/**
 * Find the child a namespaced path belongs to. A namespaced child owns paths
 * under `<namespace>/`; the prefix is stripped before the call. When no
 * namespace matches, the sole/primary passthrough child serves the raw path.
 */
function route(
  children: readonly CompositeSkillSourceChild[],
  skillPath: string,
): { source: SkillSource; skillPath: string } | undefined {
  for (const child of children) {
    if (child.namespace === null) continue;
    const prefix = `${child.namespace}${SEPARATOR}`;
    if (skillPath.startsWith(prefix)) {
      return { source: child.source, skillPath: skillPath.slice(prefix.length) };
    }
  }
  const passthrough = children.find((child) => child.namespace === null);
  return passthrough === undefined ? undefined : { source: passthrough.source, skillPath };
}

/**
 * Compose several SkillSources into one. Children are scanned in parallel; a
 * child that throws is reported to `onError` and skipped, never failing the
 * whole scan. On a duplicate final path the earlier child wins.
 */
export function createCompositeSkillSource(
  children: ReadonlyArray<CompositeSkillSourceChild>,
  onError?: (label: string, err: unknown) => void,
): SkillSource {
  const kids = children.map((child) => {
    assertNamespace(child.namespace, child.label);
    return child;
  });

  return {
    async scan(options?: SkillSourceScanOptions): Promise<readonly SkillSourceEntry[]> {
      const batches = await Promise.all(
        kids.map(async (child): Promise<readonly SkillSourceEntry[]> => {
          try {
            const entries = await child.source.scan(options);
            return entries.map((entry) => ({
              path: prefixPath(child.namespace, entry.path),
              frontmatter: entry.frontmatter,
              files: entry.files,
              // Adapter-set (ADR 0015): dropping it would relabel an agent skill as operator.
              ...(entry.origin === undefined ? {} : { origin: entry.origin }),
              // Adapter-set (ADR 0019): dropping it would make upstream content hint-eligible.
              ...(entry.thirdParty === true ? { thirdParty: true as const } : {}),
            }));
          } catch (err) {
            onError?.(child.label, err);
            return [];
          }
        }),
      );

      const seen = new Set<string>();
      const merged: SkillSourceEntry[] = [];
      for (const batch of batches) {
        for (const entry of batch) {
          if (seen.has(entry.path)) continue;
          seen.add(entry.path);
          merged.push(entry);
        }
      }
      return merged;
    },

    async readFile(skillPath: string, filePath: string): Promise<Uint8Array> {
      const target = route(kids, skillPath);
      if (target === undefined) throw new SkillNotFoundError(`${skillPath}/${filePath}`);
      return target.source.readFile(target.skillPath, filePath);
    },

    async listDir(skillPath: string, dirPath: string): Promise<readonly SkillSourceDirEntry[]> {
      const target = route(kids, skillPath);
      if (target === undefined) throw new SkillNotFoundError(skillPath);
      return target.source.listDir(target.skillPath, dirPath);
    },
  };
}
