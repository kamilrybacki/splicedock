// Persistence port for runtime feature toggles (flipped from the admin UI, no redeploy).

export interface RuntimeSettingRow {
  readonly key: string;
  readonly value: string;
  readonly updatedAt: number;
  readonly updatedBy: string;
}

export interface RuntimeSettingsRepository {
  get(key: string): Promise<RuntimeSettingRow | null>;
  set(key: string, value: string, updatedBy: string, now: number): Promise<void>;
  /** Remove a row; a missing key is a no-op. */
  delete(key: string): Promise<void>;
}
