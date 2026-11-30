// One-time data migration for 4.0: backend credentials live on the tool, so a
// stored profile manifest may no longer carry a `credentials` key. Manifests
// seeded or saved before 4.0 do, and the strict profile schema rejects them,
// which drops the profile at load. This strips only that key from the stored
// manifest. The schema itself stays strict and has no shim for the old key.

import type { RuntimeProfileRepository } from '../../../contracts/outbound/repositories.js';
import type { LogFields } from '../../../common/logger.js';
import { parseProfileManifest, type ProfileManifestCodec } from '../manifest.js';

const LEGACY_KEY = 'credentials';
const MIGRATION_ACTOR = 'migration:strip-legacy-credentials';

interface MigrationLog {
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
}

export interface StripLegacyCredentialsSummary {
  migrated: number;
  /** Rows that carried the key but were left unchanged (still invalid, or a concurrent write). */
  skipped: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The manifest without the legacy key, or null when there is nothing to strip. */
function withoutLegacyKey(codec: ProfileManifestCodec, manifest: string): string | null {
  let document: unknown;
  try {
    document = codec.parse(manifest);
  } catch {
    return null; // Malformed YAML is not this migration's concern; the loader reports it.
  }
  if (!isPlainObject(document) || !Object.hasOwn(document, LEGACY_KEY)) return null;
  const rest = Object.fromEntries(Object.entries(document).filter(([key]) => key !== LEGACY_KEY));
  return codec.dump(rest);
}

/** Idempotent: a second run finds no `credentials` key and changes nothing. */
export async function stripLegacyProfileCredentials(
  store: RuntimeProfileRepository,
  log: MigrationLog,
  codec: ProfileManifestCodec,
): Promise<StripLegacyCredentialsSummary> {
  const summary: StripLegacyCredentialsSummary = { migrated: 0, skipped: 0 };

  for (const row of await store.listRuntimeProfiles()) {
    if (row.manifest_yaml === null) continue;
    const stripped = withoutLegacyKey(codec, row.manifest_yaml);
    if (stripped === null) continue;

    let profile;
    try {
      profile = parseProfileManifest(codec, stripped, row.name).profile;
    } catch (error) {
      summary.skipped += 1;
      log.warn('legacy profile credentials not migrated: manifest is still invalid without them', {
        name: row.name,
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }

    const result = await store.saveRuntimeProfile(row.name, profile, stripped, MIGRATION_ACTOR, row.revision, row.origin);
    if (result.status !== 'ok') {
      summary.skipped += 1;
      log.warn('legacy profile credentials not migrated: profile changed concurrently', { name: row.name });
      continue;
    }
    summary.migrated += 1;
    log.info('removed legacy profile credentials from the stored manifest', { name: row.name });
  }

  if (summary.migrated > 0 || summary.skipped > 0) log.info('legacy profile credentials migration finished', { ...summary });
  return summary;
}
