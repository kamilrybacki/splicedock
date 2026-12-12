// ADR 0015 slice 2: per-profile limits for skill__learn.
//
// Both structures are per-process and in memory. After a restart the call
// window resets, and drafts with no recorded owner count against EVERY profile
// (restrictive), so a restart can neither reset nor dodge the open-draft cap.

export interface CallLimiterOptions {
  max: number;
  windowMs: number;
  now: () => number;
}

export interface CallLimiter {
  /** Take one slot for `profile`. False when the profile is over its limit. */
  take(profile: string): boolean;
}

export function createCallLimiter(options: CallLimiterOptions): CallLimiter {
  const calls = new Map<string, number[]>();
  return {
    take(profile) {
      const now = options.now();
      const recent = (calls.get(profile) ?? []).filter((at) => now - at < options.windowMs);
      if (recent.length >= options.max) {
        calls.set(profile, recent);
        return false;
      }
      calls.set(profile, [...recent, now]);
      return true;
    },
  };
}

export interface DraftLedger {
  /** Record the profile that created `name`. The first owner wins. */
  own(name: string, profile: string): void;
  /** Open drafts that `profile` owns, plus open drafts whose owner is unknown. */
  openFor(profile: string, openNames: readonly string[]): number;
}

export function createDraftLedger(): DraftLedger {
  const owners = new Map<string, string>();
  return {
    own(name, profile) {
      if (!owners.has(name)) owners.set(name, profile);
    },
    openFor(profile, openNames) {
      return openNames.filter((name) => {
        const owner = owners.get(name);
        return owner === undefined || owner === profile;
      }).length;
    },
  };
}
