// SkillRegistry: the backend-neutral core of the skills service.
//
// It holds the catalog produced by a SkillSource, validates it against the
// Agent Skills/SEP-2640 rules, enforces the per-skill limits, and applies the
// caller's profile globs on every read. It never touches the filesystem; the
// adapter is a SkillSource port.

import { minimatch } from 'minimatch';
import {
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_TOTAL_BYTES,
  DEFAULT_PAGE_SIZE,
  DEFAULT_TTL_MS,
  SKILL_DISPLAY_NAME_META,
  SKILL_FILE_NAME,
  SkillIntegrityError,
  SkillInvalidCursorError,
  SkillNotFoundError,
  SkillRegistryNotReadyError,
  type Skill,
  type SkillDirectoryPage,
  type SkillDirectoryResource,
  type SkillFileData,
  type SkillListPage,
  type SkillRejection,
  type SkillSource,
  type SkillSourceDirEntry,
  type SkillSourceScanOptions,
} from './types.js';
import { logger } from '../../common/logger.js';
import type { ServedSkill } from './hints/types.js';
import { buildSkill, type RegisteredSkill } from './build.js';
import { SkillBundleReader, createBundleHost, verifyResourceBytes } from './bundle.js';
import { agentReviewOutcome, isAgentOrigin, unreviewableAgentRejection } from './origin.js';
import { toCatalogEntry, type SkillCatalogEntry } from './catalog.js';
import { MAX_STORED_FINDINGS, aggregateDigest, parseFindings, scanSkill, verdictOf, type Finding, type ScanRule } from './scan/index.js';
import { activeCriteria, effectiveRules, isExempt } from './scan-policy/effective.js';
import { EMPTY_POLICY, type ScanPolicy } from './scan-policy/types.js';
import {
  DEFAULT_SEMANTIC_BUDGET_PER_REFRESH,
  SEMANTIC_NOT_ASKED_FINDING,
  SEMANTIC_UNAVAILABLE_FINDING,
  isWorse,
  keepSemantic,
  runSemanticReview,
  type SemanticReview,
} from './semantic.js';
import type { SkillReviewRecord, SkillReviewStatus, SkillReviewStore } from './review.js';
import type { ListedMentions, MentionCheck } from './mentions.js';
import {
  directoryUri,
  isSafeDirectoryPath,
  isSafeRelativePath,
  isUsableDirectoryChild,
  mimeTypeForPath,
  parseSkillUri,
  skillUri,
} from './paths.js';

/** A skill whose content the scanner holds for review. */
export type OnSuspicious = 'review' | 'reject';

/**
 * Asks for a decision on a held skill. Called on every refresh while the skill
 * waits, so the hook can replace a request that expired; avoiding duplicates is
 * the hook's job. `'open'`: a request is open already, nothing was sent.
 * `false` (or a rejection): nobody was asked. `void`/`true`: a new request went
 * out, which counts against the per-refresh cap.
 */
export type SkillReviewNeeded = (
  path: string,
  digest: string,
  findings: readonly Finding[],
) => void | boolean | 'open' | Promise<void | boolean | 'open'>;

/** Default ceiling on fresh review requests one catalog refresh may make. */
export const DEFAULT_MAX_REVIEW_REQUESTS_PER_REFRESH = 20;

export interface SkillScanOptions {
  /** When false (the default), content scanning is inactive. */
  enabled: boolean;
  /** What to do with suspicious content; default `review`. */
  onSuspicious?: OnSuspicious;
  /** Also ask the `semanticReview` port about new content; needs that port. */
  semantic?: boolean;
}

export interface SkillRegistryOptions {
  source: SkillSource;
  /** Per-skill file cap; default 512. */
  maxFiles?: number;
  /** Per-skill total byte cap; default 16 MiB. */
  maxTotalBytes?: number;
  /** Freshness hint carried on list/get results; default 5 minutes. */
  ttlMs?: number;
  /** Skills per `list` page; default 100. */
  pageSize?: number;
  /** Children per `listDirectory` page; defaults to `pageSize`. */
  directoryPageSize?: number;
  /** Called once per skill refused during `refresh`. */
  onReject?: (rejection: SkillRejection) => void;
  /**
   * Called once per (path, digest, outcome) when the scanner holds a skill back.
   * Carries rule ids only, never the matching content.
   */
  onScanOutcome?: (event: SkillScanOutcome) => void;
  /**
   * Adapter-level refusals that never reach the registry's scan (for example a
   * skill an upstream adapter skipped). Read on every access so a source that
   * rescans keeps them current.
   */
  extraRejections?: () => readonly SkillRejection[];
  /**
   * Content scanner policy. Scanning only runs when this is enabled AND a
   * review store is supplied; otherwise the catalog behaves exactly as before.
   */
  scan?: SkillScanOptions;
  /** Durable decisions the scanner consults before re-scanning unchanged content. */
  reviewStore?: SkillReviewStore;
  /** Called for every skill that waits for a decision. */
  onReviewNeeded?: SkillReviewNeeded;
  /**
   * Fresh review requests a single refresh may make. Undecided skills beyond
   * the cap stay pending and are requested by a later refresh, so enabling the
   * scanner on a large catalog does not flood the operator with pushes.
   */
  maxReviewRequestsPerRefresh?: number;
  /**
   * Model-based review of content seen for the first time. It can only add a
   * medium finding; it never clears a deterministic one. Runs only when
   * `scan.semantic` is true.
   */
  semanticReview?: SemanticReview;
  /** Semantic calls one refresh may make; default 20. Skills beyond it stay pending. */
  maxSemanticReviewsPerRefresh?: number;
  /** The first scan asks no model, so a slow one cannot hold up a start. New skills stay pending until the next refresh. */
  semanticReviewLater?: boolean;
  /**
   * Operator scan policy (custom rules, rule overrides, exemptions). One snapshot
   * is taken per refresh. A failing provider falls back to the shipped rules.
   */
  scanPolicy?: { current(): Promise<ScanPolicy> };
  /**
   * Threat lists that name packages, repositories and hosts (ADR 0020). One snapshot
   * is taken per refresh; undefined means that no list is in use. They only apply
   * while the scanner is on, and lists that cannot be read hold nothing back.
   */
  threatLists?: { current(): Promise<MentionCheck | undefined> };
}

interface Page<T> {
  items: T[];
  nextCursor?: string;
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive integer`);
  return value;
}

/** Skill directory path encoded in a `skill://<path>/SKILL.md` URI. */
function skillPathOf(skill: Skill): string {
  const decoded = parseSkillUri(skill.uri);
  if (decoded === undefined) return skill.frontmatter.name;
  const suffix = `/${SKILL_FILE_NAME}`;
  return decoded.endsWith(suffix) ? decoded.slice(0, -suffix.length) : decoded;
}

function encodeCursor(offset: number): string {
  return Buffer.from(String(offset), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): number {
  let text: string;
  try {
    text = Buffer.from(cursor, 'base64url').toString('utf8');
  } catch {
    throw new SkillInvalidCursorError(cursor);
  }
  if (!/^(?:0|[1-9][0-9]*)$/.test(text)) throw new SkillInvalidCursorError(cursor);
  const offset = Number(text);
  if (!Number.isSafeInteger(offset)) throw new SkillInvalidCursorError(cursor);
  return offset;
}

function paginate<T>(items: readonly T[], cursor: string | undefined, pageSize: number): Page<T> {
  const offset = cursor === undefined ? 0 : decodeCursor(cursor);
  if (offset > items.length) throw new SkillInvalidCursorError(cursor ?? '');
  const end = Math.min(offset + pageSize, items.length);
  const page: Page<T> = { items: items.slice(offset, end) };
  if (end < items.length) page.nextCursor = encodeCursor(end);
  return page;
}

/** The synthetic finding used when content cannot be read or scanned. */
function scanErrorFinding(): Finding {
  return { ruleId: 'scan-error', severity: 'medium', file: '', line: 0, excerpt: '' };
}

/** A skill that waits for a decision on exactly this content. */
interface HeldSkill {
  readonly path: string;
  readonly digest: string;
  readonly findings: readonly Finding[];
}

/** State of one refresh; local so overlapping refreshes stay independent. */
interface RefreshBudget {
  readonly held: HeldSkill[];
  semanticCalls: number;
  readonly maxSemanticCalls: number;
  epoch: number;
  /** Rules and policy are one snapshot for the whole refresh. */
  rules: readonly ScanRule[];
  policy: ScanPolicy;
  readonly lists: MentionCheck | undefined;
  /** What the skills of this refresh mention that is on a list, by path. */
  readonly mentions: Map<string, readonly Finding[]>;
}

/** A skill the scanner held back; `ruleIds` never carry matched content. */
export interface SkillScanOutcome {
  path: string;
  digest: string;
  outcome: 'blocked' | 'pending_review';
  ruleIds: readonly string[];
}

export class SkillRegistry {
  private readonly source: SkillSource;
  private readonly maxFiles: number;
  private readonly maxTotalBytes: number;
  private readonly pageSize: number;
  private readonly directoryPageSize: number;
  private readonly onReject?: (rejection: SkillRejection) => void;
  private readonly onScanOutcome?: (event: SkillScanOutcome) => void;
  private readonly reportedOutcomes = new Set<string>();
  private readonly extraRejections?: () => readonly SkillRejection[];
  private readonly reviewStore?: SkillReviewStore;
  private readonly scanActive: boolean;
  private readonly onSuspicious: OnSuspicious;
  private readonly onReviewNeeded?: SkillReviewNeeded;
  private readonly maxReviewRequestsPerRefresh: number;
  private readonly _ttlMs: number;
  private readonly semanticReview?: SemanticReview;
  private readonly semanticAlways: boolean;
  private readonly maxSemanticPerRefresh: number;
  private readonly semanticLater: boolean;
  /** Refresh counter and semantic failures, for back-off between refreshes. */
  private refreshEpoch = 0;
  private readonly semanticFailures = new Map<string, { count: number; retryAtEpoch: number }>();
  /** Held content somebody was already asked about; the others go first. */
  private askedReviews: ReadonlySet<string> = new Set();

  private entries: RegisteredSkill[] = [];
  private byUri = new Map<string, RegisteredSkill>();
  /** Registered skills sorted by descending path length, for longest-prefix matching. */
  private byPath: RegisteredSkill[] = [];
  /** Paths held out of the catalog by the scanner; their files stay hidden too. */
  private blockedPaths = new Set<string>();
  private exemptPaths = new Set<string>();
  private readonly scanPolicy: SkillRegistryOptions['scanPolicy'];
  private readonly threatLists: SkillRegistryOptions['threatLists'];
  private listedMentions: ReadonlyMap<string, readonly Finding[]> | undefined;
  private rejectionList: SkillRejection[] = [];
  private loaded = false;
  /** The scan running now, the one follow-up queued behind it, and the newest of either. */
  private inFlight: Promise<readonly SkillRejection[]> | undefined;
  private followUp: Promise<readonly SkillRejection[]> | undefined;
  private followUpCollects = false;
  private latest: Promise<readonly SkillRejection[]> | undefined;
  private refreshedAt: number | undefined;
  private readonly catalogListeners = new Set<() => void>();
  private readonly bundleReader = new SkillBundleReader(createBundleHost({
    catalog: () => ({ byUri: this.byUri, byPath: this.byPath }),
    allows: (globs, skill) => this.allows(globs, skill),
    isBlocked: (path) => this.isBlockedPath(path),
    readSource: (skillPath, file) => this.source.readFile(skillPath, file),
    refreshing: () => this.inFlight !== undefined,
  }));

  constructor(options: SkillRegistryOptions) {
    this.source = options.source;
    this.maxFiles = positiveInteger(options.maxFiles, DEFAULT_MAX_FILES, 'maxFiles');
    this.maxTotalBytes = positiveInteger(options.maxTotalBytes, DEFAULT_MAX_TOTAL_BYTES, 'maxTotalBytes');
    this._ttlMs = positiveInteger(options.ttlMs, DEFAULT_TTL_MS, 'ttlMs');
    this.pageSize = positiveInteger(options.pageSize, DEFAULT_PAGE_SIZE, 'pageSize');
    this.directoryPageSize = positiveInteger(options.directoryPageSize, this.pageSize, 'directoryPageSize');
    this.onReject = options.onReject;
    this.onScanOutcome = options.onScanOutcome;
    this.extraRejections = options.extraRejections;
    this.reviewStore = options.reviewStore;
    this.scanPolicy = options.scanPolicy;
    this.threatLists = options.threatLists;
    // Scanning requires both the switch and a store: with no store there is
    // nowhere to persist a decision, so the catalog is left exactly as before.
    this.scanActive = options.scan?.enabled === true && options.reviewStore !== undefined;
    this.onSuspicious = options.scan?.onSuspicious ?? 'review';
    if (options.scan?.semantic === true && options.semanticReview === undefined) {
      throw new Error('scan.semantic requires a semanticReview port');
    }
    // The port is kept even when `scan.semantic` is off: panel-defined judge
    // criteria can switch the review on per refresh (see `reviewSkill`).
    this.semanticReview = options.semanticReview;
    this.semanticAlways = options.scan?.semantic === true;
    this.maxSemanticPerRefresh = positiveInteger(
      options.maxSemanticReviewsPerRefresh,
      DEFAULT_SEMANTIC_BUDGET_PER_REFRESH,
      'maxSemanticReviewsPerRefresh',
    );
    this.semanticLater = options.semanticReviewLater === true;
    this.onReviewNeeded = options.onReviewNeeded;
    this.maxReviewRequestsPerRefresh = positiveInteger(
      options.maxReviewRequestsPerRefresh,
      DEFAULT_MAX_REVIEW_REQUESTS_PER_REFRESH,
      'maxReviewRequestsPerRefresh',
    );
  }

  /** Build a registry from a source and return it ready to serve. */
  static async create(options: SkillRegistryOptions): Promise<SkillRegistry> {
    const registry = new SkillRegistry(options);
    await registry.refresh();
    return registry;
  }

  /** Freshness hint for list/get results. */
  get ttlMs(): number {
    return this._ttlMs;
  }

  /** Skills refused during the most recent scan, including adapter-level ones. */
  get rejections(): readonly SkillRejection[] {
    const extra = this.extraRejections?.() ?? [];
    return extra.length === 0 ? this.rejectionList : [...this.rejectionList, ...extra];
  }

  get isLoaded(): boolean {
    return this.loaded;
  }

  /** Epoch ms of the last successful `refresh()`; undefined before the first. */
  get lastRefreshedAt(): number | undefined {
    return this.refreshedAt;
  }

  /**
   * Every served skill, ungated and unpaginated, sorted by path. For operator
   * views only; MCP clients go through `list()`, which applies profile gating.
   */
  catalog(): readonly SkillCatalogEntry[] {
    this.ensureReady();
    return this.entries.map(toCatalogEntry).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  /**
   * Plain copies of every served skill, ungated, for the discovery-hint index.
   * Never hands out registry objects, so a caller cannot mutate the catalog.
   */
  servedSkills(): readonly ServedSkill[] {
    this.ensureReady();
    return this.entries.map((entry) => ({
      path: entry.path,
      uri: entry.skill.uri,
      name: entry.skill.frontmatter.name,
      description: entry.skill.frontmatter.description,
      origin: entry.origin,
      thirdParty: entry.thirdParty === true,
      skillMdDigest: entry.files.get('SKILL.md')?.digest ?? '',
      // Deep copy: nested frontmatter values (tool lists, metadata) stay the registry's own.
      frontmatter: structuredClone(entry.skill.frontmatter) as Record<string, unknown>,
    }));
  }

  /**
   * URI and frontmatter name of every skill the profile globs admit, in one
   * pass (no pagination), for the discovery-hint ranking.
   */
  visibleSkillRefs(profileGlobs: readonly string[]): readonly { readonly uri: string; readonly name: string }[] {
    this.ensureReady();
    return this.entries
      .filter((entry) => this.allows(profileGlobs, entry.skill))
      .map((entry) => ({ uri: entry.skill.uri, name: entry.skill.frontmatter.name }));
  }

  /** Whether the profile globs admit the served skill at `uri`; false when unknown. */
  admitsUri(uri: string, profileGlobs: readonly string[]): boolean {
    this.ensureReady();
    const registered = this.byUri.get(uri);
    return registered !== undefined && this.allows(profileGlobs, registered.skill);
  }

  /** SKILL.md text of one served skill (digest-verified), ungated. */
  async readSkillMarkdown(uri: string): Promise<string> {
    const file = await this.readFile(uri, 'SKILL.md');
    return new TextDecoder().decode(file.bytes);
  }

  /** Listener fires after every refresh that swapped the catalog. Returns an unsubscribe. */
  onCatalogChanged(listener: () => void): () => void {
    this.catalogListeners.add(listener);
    return () => { this.catalogListeners.delete(listener); };
  }

  private notifyCatalogChanged(): void {
    for (const listener of [...this.catalogListeners]) {
      // A hint failure must never fail a refresh.
      try {
        listener();
      } catch (error) {
        logger.warn('skills: catalog-change listener failed', { error: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  /**
   * For every served skill path, the profiles whose `skills:` globs admit it.
   * Uses the same `allows` gate as `list()`/`read()`, so the operator view can
   * never disagree with what a client is actually served.
   */
  profilesFor(profiles: readonly { readonly name: string; readonly skills?: readonly string[] | undefined }[]): ReadonlyMap<string, readonly string[]> {
    this.ensureReady();
    const out = new Map<string, readonly string[]>();
    for (const entry of this.entries) {
      out.set(entry.path, profiles.filter((profile) => this.allows(profile.skills, entry.skill)).map((profile) => profile.name));
    }
    return out;
  }

  /** Number of skills in the current catalog (validated and serveable). */
  get count(): number {
    return this.entries.length;
  }

  /**
   * Scan the source and atomically replace the catalog. Invalid or oversized
   * skills are skipped, collected and reported; a scan failure leaves the
   * previous catalog untouched.
   *
   * Refreshes are serialized: sources keep per-scan state, so two overlapping
   * scans would corrupt each other and a slow stale scan could overwrite a
   * newer catalog. A call made while a refresh is running joins at most ONE
   * follow-up refresh that starts after it, so a change made mid-scan is still
   * picked up. Every caller resolves with the last refresh's rejections, and a
   * failure rejects without wedging later calls. A follow-up only collects when
   * nobody asked for a scan of the servers.
   */
  refresh({ collect = false }: SkillSourceScanOptions = {}): Promise<readonly SkillRejection[]> {
    // A queued follow-up counts as busy: `inFlight` clears a few microtasks
    // before the follow-up starts, and a call landing in that gap must join it.
    if (this.inFlight === undefined && this.followUp === undefined) return this.settle(this.startRefresh(collect));
    this.followUpCollects = collect && (this.followUp === undefined || this.followUpCollects);
    if (this.followUp === undefined) {
      // A failed earlier scan must not cancel the follow-up: it rescans anyway.
      const queued: Promise<readonly SkillRejection[]> = (this.inFlight ?? Promise.resolve([]))
        .then(() => undefined, () => undefined)
        .then(() => {
          this.followUp = undefined;
          return this.startRefresh(this.followUpCollects);
        });
      this.followUp = queued;
      this.latest = queued;
    }
    return this.settle(this.followUp);
  }

  /** Resolve with the outcome of the newest refresh queued behind `run`. */
  private async settle(run: Promise<readonly SkillRejection[]>): Promise<readonly SkillRejection[]> {
    const result = await run;
    const newest = this.latest;
    return newest === undefined || newest === run ? result : this.settle(newest);
  }

  private startRefresh(collect: boolean): Promise<readonly SkillRejection[]> {
    const run: Promise<readonly SkillRejection[]> = this.scanAndSwap(collect).finally(() => {
      if (this.inFlight === run) this.inFlight = undefined;
    });
    this.inFlight = run;
    this.latest = run;
    return run;
  }

  private async scanAndSwap(collect: boolean): Promise<readonly SkillRejection[]> {
    // Counters are local to this refresh so overlapping refreshes cannot reset each other.
    // The scan starts synchronously (callers rely on it); the policy is read after it.
    const scanning = this.source.scan({ collect });
    scanning.catch(() => undefined); // awaited below; avoids an unhandled-rejection window
    const policy = await this.policySnapshot();
    const lists = this.scanActive ? await this.threatLists?.current().catch(() => undefined) : undefined;
    const budget: RefreshBudget = {
      held: [],
      semanticCalls: 0,
      maxSemanticCalls: this.semanticLater && !this.loaded ? 0 : this.maxSemanticPerRefresh,
      epoch: ++this.refreshEpoch,
      rules: effectiveRules(policy),
      policy,
      lists,
      mentions: new Map(),
    };
    const exempt = new Set<string>();
    const scanned = await scanning;
    const built: RegisteredSkill[] = [];
    const rejections: SkillRejection[] = [];
    const blockedPaths = new Set<string>();
    const seen = new Set<string>();

    for (const entry of scanned) {
      const result = buildSkill(entry, { maxFiles: this.maxFiles, maxTotalBytes: this.maxTotalBytes });
      if (!result.ok) {
        rejections.push(result.rejection);
        continue;
      }
      const { value } = result;
      if (seen.has(value.skill.uri)) {
        rejections.push({
          path: value.path,
          uri: value.skill.uri,
          reason: 'duplicate-uri',
          message: `duplicate skill uri ${value.skill.uri}`,
        });
        continue;
      }
      seen.add(value.skill.uri);

      if (this.scanActive && isExempt(budget.policy, value.path, value.origin)) {
        // Operator-origin only (isExempt): agent-authored skills are always reviewed.
        exempt.add(value.path);
      } else if (this.scanActive) {
        const refusal = await this.reviewSkill(value, budget);
        if (refusal !== undefined) {
          rejections.push(refusal);
          blockedPaths.add(value.path);
          continue;
        }
      } else if (isAgentOrigin(value.origin)) {
        // No scanner or store: agent skills have no review path, so never serve them.
        rejections.push(unreviewableAgentRejection(value.path, value.skill.uri));
        blockedPaths.add(value.path);
        continue;
      }
      built.push(value);
    }

    this.disambiguate(built);
    built.sort((a, b) => (a.skill.uri < b.skill.uri ? -1 : a.skill.uri > b.skill.uri ? 1 : 0));

    this.entries = built;
    this.byUri = new Map(built.map((entry) => [entry.skill.uri, entry]));
    this.byPath = [...built].sort((a, b) => b.path.length - a.path.length || (a.path < b.path ? -1 : 1));
    this.blockedPaths = blockedPaths;
    this.exemptPaths = exempt;
    this.listedMentions = lists && budget.mentions;
    this.rejectionList = rejections;
    this.loaded = true;
    this.refreshedAt = Date.now();

    this.notifyCatalogChanged();
    for (const refused of rejections) this.onReject?.(refused);
    await this.requestReviews(budget.held);
    return [...rejections];
  }

  /**
   * Ask the model again about skills it could not judge, instead of waiting out
   * their back-off. For an operator's rescan, or when the endpoint changed.
   */
  resetModelBackoff(): void {
    this.semanticFailures.clear();
  }

  /**
   * Run one otherwise-valid skill through the content scanner. Returns a
   * rejection when the skill must not enter the catalog, undefined to serve it.
   * The aggregate digest covers every file's content; a cached review row lets
   * unchanged content skip the scan and reuse the operator's decision.
   */
  /** One policy read per refresh; a failing provider means the shipped rules, never a failed refresh. */
  /** Paths served without review under an operator exemption (last refresh). */
  exemptedPaths(): readonly string[] {
    return [...this.exemptPaths].sort();
  }

  /**
   * What the skills mention that is on a threat list, by path, as of the last refresh.
   * Undefined when they were not compared with one.
   */
  mentions(): ReadonlyMap<string, readonly Finding[]> | undefined {
    return this.listedMentions;
  }

  private async policySnapshot(): Promise<ScanPolicy> {
    const provider = this.scanPolicy;
    if (provider === undefined) return EMPTY_POLICY;
    try {
      return await provider.current();
    } catch {
      return EMPTY_POLICY;
    }
  }

  private async reviewSkill(entry: RegisteredSkill, budget: RefreshBudget): Promise<SkillRejection | undefined> {
    const files = [...entry.files];
    const digest = aggregateDigest(files.map(([path, resource]) => ({ path, digest: resource.digest })));
    const refuse = (reason: 'blocked' | 'pending_review', found: readonly Finding[]): SkillRejection => {
      this.noteOutcome(entry.path, digest, reason, found);
      return this.scanRejection(entry, digest, reason, found);
    };
    const hold = (found: readonly Finding[]): SkillRejection => {
      budget.held.push({ path: entry.path, digest, findings: found });
      return refuse('pending_review', found);
    };

    const bytes: Array<{ path: string; bytes: Uint8Array }> = [];
    let readFailed = false;
    for (const [filePath, resource] of files) {
      try {
        const content = await this.source.readFile(entry.path, filePath);
        verifyResourceBytes(resource, content);
        bytes.push({ path: filePath, bytes: content });
      } catch (error) {
        // The verdict would be stored for the files of the scan, which these are not.
        if (error instanceof SkillIntegrityError) {
          return { path: entry.path, uri: entry.skill.uri, reason: 'unreadable', message: 'its files changed while they were checked; the next scan checks them again' };
        }
        readFailed = true;
        break;
      }
    }

    // Also for a skill that its content holds back: whoever decides about it wants to know.
    const listed = budget.lists?.(entry.path, digest, bytes);
    if (listed !== undefined && listed.findings.length > 0) budget.mentions.set(entry.path, listed.findings);

    let row: SkillReviewRecord | null;
    try {
      row = await this.reviewStore!.get(entry.path, digest);
    } catch {
      return refuse('blocked', [{ ruleId: 'scan-error', severity: 'medium', file: '', line: 0, excerpt: '' }]);
    }

    let verdict: string;
    let findings: readonly Finding[];
    if (row !== null) {
      verdict = row.verdict ?? 'suspicious';
      findings = parseFindings(row.findingsJson);
      if (readFailed) {
        verdict = 'suspicious';
        findings = [scanErrorFinding()];
      } else {
        // Rules added since the row was written apply to every row, so an
        // approval can never override current critical findings.
        const rescanned = await this.rescan(entry, bytes, digest, verdict, findings, budget.rules);
        verdict = rescanned.verdict;
        findings = rescanned.findings;
      }
    } else if (readFailed) {
      verdict = 'suspicious';
      findings = [scanErrorFinding()];
    } else {
      try {
        const result = scanSkill(bytes, budget.rules, { frontmatter: entry.skill.frontmatter });
        verdict = result.verdict;
        findings = result.findings;
      } catch {
        verdict = 'suspicious';
        findings = [scanErrorFinding()];
      }
    }

    const criteria = activeCriteria(budget.policy);
    if (
      row === null && !readFailed && verdict !== 'dangerous' && this.semanticReview !== undefined &&
      (this.semanticAlways || criteria.length > 0)
    ) {
      // No outcome yet, so nothing to report: the next scan follows at once.
      if (budget.maxSemanticCalls === 0) return this.scanRejection(entry, digest, 'pending_review', [...findings, SEMANTIC_NOT_ASKED_FINDING]);
      const failureKey = `${entry.path}\0${digest}`;
      const failure = this.semanticFailures.get(failureKey);
      if (budget.semanticCalls >= budget.maxSemanticCalls || (failure !== undefined && failure.retryAtEpoch > budget.epoch)) {
        return refuse('pending_review', [...findings, SEMANTIC_UNAVAILABLE_FINDING]);
      }
      // Reserve the slot before awaiting so the budget holds under any ordering.
      budget.semanticCalls += 1;
      const outcome = await runSemanticReview(this.semanticReview, bytes, criteria);
      if (outcome.kind === 'unavailable') {
        // Nothing is stored. Back off exponentially (2, 4, ... 32 refreshes) so
        // a persistently failing skill stops eating the budget of later ones.
        const count = (failure?.count ?? 0) + 1;
        this.semanticFailures.set(failureKey, { count, retryAtEpoch: budget.epoch + Math.min(2 ** count, 32) });
        return refuse('pending_review', [...findings, SEMANTIC_UNAVAILABLE_FINDING]);
      }
      this.semanticFailures.delete(failureKey);
      if (outcome.kind === 'finding') {
        findings = [...findings, outcome.finding];
        verdict = verdictOf(findings);
      } else if (outcome.kind === 'findings') {
        findings = [...findings, ...outcome.findings];
        verdict = verdictOf(findings);
      }
    }

    if (row === null) {
      try {
        row = await this.reviewStore!.upsertPending(entry.path, digest, verdict, JSON.stringify(findings), Date.now());
      } catch {
        return refuse('blocked', [scanErrorFinding()]);
      }
      // A concurrent refresh may have stored this digest first. Keep the worse
      // result: adopt a worse stored verdict, or write ours over a cleaner one.
      const persisted = row.verdict ?? 'suspicious';
      if (isWorse(persisted, verdict)) {
        verdict = persisted;
        findings = parseFindings(row.findingsJson);
      } else if (isWorse(verdict, persisted)) {
        try {
          await this.reviewStore!.updateScan(entry.path, digest, verdict, JSON.stringify(findings));
        } catch {
          // The in-memory verdict still applies to this refresh.
        }
      }
    }

    // The content itself may be served; what it mentions can still hold it back.
    const serve = (): Promise<SkillRejection | undefined> => this.reviewMentions(entry, digest, listed, budget);
    if (verdict === 'dangerous') return refuse('blocked', findings);
    if (verdict === 'clean' && !isAgentOrigin(entry.origin)) return serve();
    if (verdict === 'clean') {
      const outcome = agentReviewOutcome(row.status);
      if (outcome === 'serve') return serve();
      return outcome === 'block' ? refuse('blocked', findings) : hold(findings);
    }

    // Suspicious or unrecognised: an explicit approval is the only way through.
    // A read failure means integrity could not be confirmed, so it never serves
    // even if an older row for this digest was approved.
    if (readFailed) return this.onSuspicious === 'reject' ? refuse('blocked', findings) : hold(findings);
    const status: SkillReviewStatus = row.status ?? 'pending';
    if (status === 'approved') return serve();
    if (status === 'rejected') return refuse('blocked', findings);
    return this.onSuspicious === 'reject' ? refuse('blocked', findings) : hold(findings);
  }

  /**
   * Hold a skill back for what it mentions. This is no part of the stored verdict,
   * which can only get worse: a list can withdraw an entry, and then nothing holds
   * the skill any more. An approval covers this content with these mentions, so a
   * new entry on a list asks again.
   */
  private async reviewMentions(
    entry: RegisteredSkill,
    digest: string,
    listed: ListedMentions | undefined,
    budget: RefreshBudget,
  ): Promise<SkillRejection | undefined> {
    if (listed === undefined || listed.action === 'none') return undefined;
    const { action, findings } = listed;
    const subject = aggregateDigest([
      { path: 'content', digest },
      ...findings.map((finding) => ({ path: finding.ruleId, digest: `${finding.severity} ${finding.excerpt}` })),
    ]);
    const shown = findings.slice(0, MAX_STORED_FINDINGS);
    let status: SkillReviewStatus | undefined;
    try {
      status = (await this.reviewStore!.upsertPending(entry.path, subject, 'suspicious', JSON.stringify(shown), Date.now())).status;
    } catch {
      // An approval that cannot be read is none.
    }
    if (action === 'review' && status === 'approved') return undefined;
    const outcome = action === 'block' || status === 'rejected' || this.onSuspicious === 'reject' ? 'blocked' : 'pending_review';
    if (outcome === 'pending_review') budget.held.push({ path: entry.path, digest: subject, findings: shown });
    this.noteOutcome(entry.path, subject, outcome, findings);
    return this.scanRejection(entry, subject, outcome, findings);
  }

  /**
   * Re-run the pure scanner over an undecided row. Findings from the model are
   * kept. The row is rewritten only when the verdict gets worse.
   */
  private async rescan(
    entry: RegisteredSkill,
    bytes: readonly { path: string; bytes: Uint8Array }[],
    digest: string,
    storedVerdict: string,
    stored: readonly Finding[],
    rules: readonly ScanRule[],
  ): Promise<{ verdict: string; findings: readonly Finding[] }> {
    let merged: Finding[];
    try {
      const result = scanSkill(bytes, rules, { frontmatter: entry.skill.frontmatter });
      merged = [...result.findings, ...keepSemantic(stored)];
    } catch {
      return { verdict: 'suspicious', findings: [scanErrorFinding()] };
    }
    const verdict = verdictOf(merged);
    if (!isWorse(verdict, storedVerdict)) return { verdict: storedVerdict, findings: stored };
    try {
      await this.reviewStore!.updateScan(entry.path, digest, verdict, JSON.stringify(merged));
    } catch {
      // The in-memory verdict still applies to this refresh.
    }
    return { verdict, findings: merged };
  }

  /**
   * Ask for a decision on every held skill, with at most
   * `maxReviewRequestsPerRefresh` new requests. Skills nobody was asked about
   * go first, so renewed requests cannot crowd them out.
   */
  private async requestReviews(held: readonly HeldSkill[]): Promise<void> {
    const callback = this.onReviewNeeded;
    if (callback === undefined) return;
    const keyOf = (skill: HeldSkill): string => `${skill.path}\0${skill.digest}`;
    const known = held.filter((skill) => this.askedReviews.has(keyOf(skill)));
    const asked = new Set(known.map(keyOf));
    let sent = 0;
    for (const skill of [...held.filter((entry) => !asked.has(keyOf(entry))), ...known]) {
      if (sent >= this.maxReviewRequestsPerRefresh) break;
      try {
        const answer = await callback(skill.path, skill.digest, skill.findings);
        if (answer === false) continue;
        asked.add(keyOf(skill));
        if (answer !== 'open') sent += 1;
      } catch {
        // The hook only asks for a review; a failure must not break the refresh.
      }
    }
    this.askedReviews = asked;
  }

  /** Report a hold-back once per (path, digest, outcome); a hook failure never breaks a refresh. */
  private noteOutcome(path: string, digest: string, outcome: 'blocked' | 'pending_review', findings: readonly Finding[]): void {
    if (this.onScanOutcome === undefined) return;
    const key = `${path}\0${digest}\0${outcome}`;
    if (this.reportedOutcomes.has(key)) return;
    if (this.reportedOutcomes.size >= 10_000) this.reportedOutcomes.clear();
    this.reportedOutcomes.add(key);
    try {
      this.onScanOutcome({ path, digest, outcome, ruleIds: [...new Set(findings.map((f) => f.ruleId))] });
    } catch {
      // Observability only.
    }
  }

  /** A rejection carrying rule ids only, never the matching content. */
  private scanRejection(
    entry: RegisteredSkill,
    digest: string,
    reason: 'blocked' | 'pending_review',
    findings: readonly Finding[],
  ): SkillRejection {
    const ruleIds = [...new Set(findings.map((finding) => finding.ruleId))];
    // Without findings it is a clean imported or learned skill (a failed scan has its own finding).
    const clean = reason === 'blocked' ? 'rejected in a review' : 'imported and learned skills always need one';
    const detail = ruleIds.length > 0 ? ruleIds.join(', ') : clean;
    const prefix = reason === 'blocked' ? 'blocked by skill scanner' : 'pending skill review';
    return {
      path: entry.path,
      uri: entry.skill.uri,
      reason,
      message: `${prefix}: ${detail}`,
      digest,
    };
  }

  /** Whether a skill path is (or is nested under) one the scanner held back. */
  private isBlockedPath(path: string): boolean {
    for (const blocked of this.blockedPaths) {
      if (path === blocked || path.startsWith(`${blocked}/`)) return true;
    }
    return false;
  }

  /**
   * Whether a profile's globs admit a skill. Globs are matched against the
   * skill's path, URI and name. The name of an upstream's skill does not count:
   * the upstream chooses it, so it must not be able to enter a profile by it.
   * An absent glob list means "no gating"; an empty list means the profile sees
   * no skills.
   */
  allows(profileGlobs: readonly string[] | undefined, skill: Skill): boolean {
    if (profileGlobs === undefined) return true;
    if (profileGlobs.length === 0) return false;
    const targets = [skillPathOf(skill), skill.uri];
    if (this.byUri.get(skill.uri)?.thirdParty !== true) targets.push(skill.frontmatter.name);
    return profileGlobs.some((glob) => targets.some((target) => minimatch(target, glob, { dot: true })));
  }

  /** One page of the skills visible to the profile, sorted by URI. */
  list(profileGlobs: readonly string[], cursor?: string): SkillListPage {
    this.ensureReady();
    const skills = this.entries
      .filter((entry) => this.allows(profileGlobs, entry.skill))
      .map((entry) => entry.skill);
    const page = paginate(skills, cursor, this.pageSize);
    return page.nextCursor === undefined ? { skills: page.items } : { skills: page.items, nextCursor: page.nextCursor };
  }

  /** One skill by its SKILL.md URI; unknown or ungated skills are not found. */
  get(uri: string, profileGlobs?: readonly string[]): Skill {
    this.ensureReady();
    const registered = this.byUri.get(uri);
    if (!registered || !this.allows(profileGlobs, registered.skill)) throw new SkillNotFoundError(uri);
    return registered.skill;
  }

  /**
   * Read one listed file. The bytes are verified against the manifest's size
   * and digest; the registry never returns content that fails either check.
   */
  async readFile(uri: string, file: string, profileGlobs?: readonly string[]): Promise<SkillFileData> {
    this.ensureReady();
    const registered = this.byUri.get(uri);
    if (!registered || !this.allows(profileGlobs, registered.skill)) throw new SkillNotFoundError(uri);
    if (!isSafeRelativePath(file)) throw new SkillNotFoundError(uri);
    // A file inside a skill the scanner held back stays hidden even when a
    // visible ancestor skill could otherwise resolve the same path.
    if (this.isBlockedPath(`${registered.path}/${file}`)) throw new SkillNotFoundError(uri);

    const resource = registered.files.get(file);
    if (!resource) throw new SkillNotFoundError(skillUri(registered.path, file));

    let bytes: Uint8Array;
    try {
      bytes = await this.source.readFile(registered.path, file);
    } catch {
      throw new SkillNotFoundError(resource.uri);
    }
    verifyResourceBytes(resource, bytes);
    return { bytes, mimeType: mimeTypeForPath(file) };
  }

  /** Atomic manifest-bound reads (see bundle.ts); globs are passed per call like `get()`. */
  bundles(): SkillBundleReader {
    this.ensureReady();
    return this.bundleReader;
  }

  /**
   * Direct children of a skill directory resource. Subdirectories carry
   * `mimeType: "inode/directory"`; a file URI or unknown directory is not found.
   */
  async listDirectory(
    uri: string,
    profileGlobs?: readonly string[],
    cursor?: string,
  ): Promise<SkillDirectoryPage> {
    this.ensureReady();
    const { registered, dirPath } = this.resolveDirectory(uri, profileGlobs);

    let children: readonly SkillSourceDirEntry[];
    try {
      children = await this.source.listDir(registered.path, dirPath);
    } catch {
      throw new SkillNotFoundError(uri);
    }

    const resources: SkillDirectoryResource[] = [];
    for (const child of children) {
      if (!isUsableDirectoryChild(child)) continue;
      const childPath = dirPath === '' ? child.name : `${dirPath}/${child.name}`;
      // Do not reveal a child directory whose contents the scanner held back.
      if (this.isBlockedPath(`${registered.path}/${childPath}`)) continue;
      resources.push({
        uri:
          child.kind === 'directory'
            ? directoryUri(registered.path, childPath)
            : skillUri(registered.path, childPath),
        name: child.name,
        mimeType: child.kind === 'directory' ? 'inode/directory' : mimeTypeForPath(child.name),
      });
    }
    resources.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    const page = paginate(resources, cursor, this.directoryPageSize);
    return page.nextCursor === undefined
      ? { resources: page.items }
      : { resources: page.items, nextCursor: page.nextCursor };
  }

  private ensureReady(): void {
    if (!this.loaded) throw new SkillRegistryNotReadyError();
  }

  private disambiguate(entries: readonly RegisteredSkill[]): void {
    const byName = new Map<string, RegisteredSkill[]>();
    for (const entry of entries) {
      const group = byName.get(entry.skill.frontmatter.name) ?? [];
      group.push(entry);
      byName.set(entry.skill.frontmatter.name, group);
    }
    for (const group of byName.values()) {
      if (group.length < 2) continue;
      for (const entry of group) {
        entry.skill._meta = { ...(entry.skill._meta ?? {}), [SKILL_DISPLAY_NAME_META]: entry.path };
      }
    }
  }

  private resolveDirectory(
    uri: string,
    profileGlobs: readonly string[] | undefined,
  ): { registered: RegisteredSkill; dirPath: string } {
    const target = parseSkillUri(uri);
    if (target === undefined) throw new SkillNotFoundError(uri);
    // Never serve a directory belonging to a skill the scanner held back.
    if (this.isBlockedPath(target)) throw new SkillNotFoundError(uri);

    const registered = this.byPath.find(
      (entry) => target === entry.path || target.startsWith(`${entry.path}/`),
    );
    if (!registered) throw new SkillNotFoundError(uri);
    if (!this.allows(profileGlobs, registered.skill)) throw new SkillNotFoundError(uri);

    const dirPath = target === registered.path ? '' : target.slice(registered.path.length + 1);
    if (!isSafeDirectoryPath(dirPath)) throw new SkillNotFoundError(uri);
    if (dirPath !== '' && registered.files.has(dirPath)) throw new SkillNotFoundError(uri);
    return { registered, dirPath };
  }
}
