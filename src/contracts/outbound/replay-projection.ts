export type ProjectionPhase = 'preview' | 'live';

/** A replay-safe view of one observed operation: no raw arguments, bodies or query strings. */
export type Projection = {
  readonly tool: string;
  readonly phase: ProjectionPhase;
  readonly seq: number;
  readonly kind: 'http' | 'operation';
  readonly method: string;
  readonly target: string;
  readonly bodyDigest: string;
  readonly bytes: number;
};

export interface ReplayProjectionRepository {
  /** Stores projections for one run, expiring at now + ttlMs. Idempotent per (profile, run, phase, seq). */
  record(profile: string, runId: string, rows: readonly Projection[], now: number, ttlMs: number): Promise<void>;
  /** Unexpired projections of one run, visible only to the profile that created them. */
  listByRun(profile: string, runId: string, now: number): Promise<readonly Projection[]>;
  purgeExpired(now: number): Promise<number>;
}
