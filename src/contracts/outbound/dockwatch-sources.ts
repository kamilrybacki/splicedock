// Persistence port for custom Dockwatch sources (ADR 0018): immutable
// definition versions plus a small state row holding the active version and
// the operator-chosen mode. Kept apart from the feed-run repository.

export type SourceMode = 'audit' | 'review' | 'block';

export interface SourceVersionRow {
  readonly id: string;
  readonly version: number;
  readonly definitionJson: string;
  readonly createdAt: number;
  readonly createdBy: string;
}

export interface SourceStateRow {
  readonly id: string;
  readonly activeVersion: number | null;
  readonly mode: SourceMode;
  readonly updatedAt: number;
}

export interface DockwatchSourcesRepository {
  /** Immutable: appends version max+1 (starting at 1) and returns it. Creates a state row (activeVersion null, mode 'audit') on first save. */
  saveVersion(id: string, definitionJson: string, createdBy: string, now: number): Promise<number>;
  getVersion(id: string, version: number): Promise<SourceVersionRow | null>;
  listVersions(id: string, limit: number): Promise<readonly SourceVersionRow[]>; // newest first
  getState(id: string): Promise<SourceStateRow | null>;
  listStates(): Promise<readonly SourceStateRow[]>; // ordered by id
  /** Points the source at an existing version (activation or rollback). False if that version does not exist. Never changes mode. */
  activate(id: string, version: number, now: number): Promise<boolean>;
  /** Stops the source (activeVersion null). Versions stay. */
  deactivate(id: string, now: number): Promise<boolean>;
  /** Operator-only mode change. False if the source does not exist. */
  setMode(id: string, mode: SourceMode, now: number): Promise<boolean>;
}
