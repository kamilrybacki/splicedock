export interface McpJudgeCache {
  /** Claim an absent or expired entry. A replica abandoned mid-request leaves an expiring lease. */
  claim(key: string, owner: string, now: number, expiresAt: number): Promise<boolean>;
  read(key: string, now: number): Promise<{ readonly value: string | null } | undefined>;
  complete(key: string, owner: string, value: string, expiresAt: number): Promise<boolean>;
}
