/**
 * Replaces secrets in a JSON value with placeholders such as `[secret-1a2b]` and leaves the rest as it is.
 * Rejects when it could not look at all of it; the caller then falls back to blocking.
 */
export interface SecretMasker {
  mask(value: unknown): Promise<unknown>;
}
