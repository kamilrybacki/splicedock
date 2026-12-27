/**
 * Replaces secrets in JSON with placeholders such as `[secret-1a2b]` and leaves the rest as it is. The JSON comes as a text, and there can
 * be more than one, each on lines of its own. Rejects when it could not look at all of it; the caller then falls back to blocking.
 */
export interface SecretMasker {
  mask(json: string): Promise<string>;
  /**
   * Only looks for what a rule knows without a guess: a password from the environment, a key of a known form or a value that is called
   * a secret. What stays could still be one. The answer may not be JSON any more, because a number becomes a `[secret]` without quotes.
   */
  maskKnown(json: string): Promise<string>;
}
