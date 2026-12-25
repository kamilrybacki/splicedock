// Composition-root supplier for the admin Skills page. The admin layer never
// imports the skills service, so everything it shows is assembled here.

import { logger } from "./common/logger.js";
import type { SkillReviewRow } from "./contracts/outbound/repositories.js";
import type { ProfileRegistry } from "./services/profiles/registry.js";
import {
  SkillRegistryNotReadyError,
  parseFindings,
  type SkillRegistry,
  type SkillRejection,
} from "./services/skills/base.js";
import type {
  SkillsCatalog,
  SkillsCatalogRejection,
} from "./services/admin/adapters/fastify/web/types.js";

export interface SkillsCatalogDeps {
  readonly skills:
    | Pick<
        SkillRegistry,
        "catalog" | "profilesFor" | "rejections" | "lastRefreshedAt"
      >
    | undefined;
  readonly store: { listSkillReviews(): Promise<readonly SkillReviewRow[]> };
  readonly profiles: Pick<ProfileRegistry, "getAllProfiles">;
  /** Hostname of this replica: the catalog describes this pod only. */
  readonly pod: string;
}

/** Rejection reasons the scanner review flow produces; every other reason is structural. */
const SCANNER_REASONS: ReadonlySet<string> = new Set([
  "pending_review",
  "blocked",
]);

/**
 * Review rows grouped per skill path, in the store's order (created_at DESC,
 * so the first row of a path is its newest).
 */
async function reviewsByPath(
  store: SkillsCatalogDeps["store"],
): Promise<Map<string, readonly SkillReviewRow[]>> {
  const byPath = new Map<string, SkillReviewRow[]>();
  try {
    for (const review of await store.listSkillReviews()) {
      const rows = byPath.get(review.skill_path);
      if (rows === undefined) byPath.set(review.skill_path, [review]);
      else rows.push(review);
    }
  } catch (err) {
    logger.warn("skills catalog: review lookup failed", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return byPath;
}

/**
 * The review row that explains a rejection: the one for the content that was
 * held. Without a digest, `pending_review` shows the newest pending row and
 * `blocked` the newest row. Structural rejections (bad frontmatter, oversized,
 * duplicate uri, ...) never carry a review, even if an older one exists for the
 * same path.
 */
function reviewFor(
  { reason, digest }: SkillRejection,
  rows: readonly SkillReviewRow[] | undefined,
): SkillReviewRow | undefined {
  if (rows === undefined || !SCANNER_REASONS.has(reason)) return undefined;
  if (digest !== undefined) {
    return rows.find((row) => row.aggregate_digest === digest);
  }
  return reason === "pending_review"
    ? rows.find((row) => row.status === "pending")
    : rows[0];
}

export function createSkillsCatalog(
  deps: SkillsCatalogDeps,
): () => Promise<SkillsCatalog> {
  return async () => {
    const { skills } = deps;
    if (skills === undefined) {
      return {
        enabled: false,
        pod: deps.pod,
        lastRefreshedAt: null,
        served: [],
        rejections: [],
      };
    }
    const profiles = deps.profiles.getAllProfiles();
    let served: SkillsCatalog["served"];
    try {
      const visible = skills.profilesFor(profiles);
      served = skills
        .catalog()
        .map((entry) => ({
          ...entry,
          profiles: [...(visible.get(entry.path) ?? [])],
        }));
    } catch (err) {
      if (!(err instanceof SkillRegistryNotReadyError)) throw err;
      served = [];
    }
    const reviews = await reviewsByPath(deps.store);
    const rejections: SkillsCatalogRejection[] = [...skills.rejections]
      .sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))
      .map((r) => {
        const review = reviewFor(r, reviews.get(r.path));
        return {
          path: r.path,
          reason: r.reason,
          message: r.message,
          findings:
            review === undefined
              ? []
              : parseFindings(review.findings_json).map((f) => ({ ...f })),
          approvalId: review?.approval_id ?? null,
        };
      });
    return {
      enabled: true,
      pod: deps.pod,
      lastRefreshedAt: skills.lastRefreshedAt ?? null,
      served,
      rejections,
    };
  };
}
