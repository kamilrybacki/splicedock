/**
 * Shortest secret the system accepts. The Dockwatch redactor does not mask anything shorter
 * (it would shred ordinary text), so a stored key must be at least this long to be maskable.
 * One constant shared by the redactor, the secret store and the admin route.
 */
export const MIN_SECRET_LEN = 4;

/** Longest secret the system accepts. */
export const MAX_SECRET_LEN = 256;
/** Printable ASCII without spaces: a secret is sent as an HTTP header, and non-latin1 would throw in fetch. */
const SECRET_CHARS = /^[\x21-\x7e]+$/;

/**
 * Whether a value may be used as a secret: maskable (>= MIN_SECRET_LEN), bounded, header-safe.
 * Applied to every EFFECTIVE key (env or stored), not only to what the admin route accepts.
 */
export function isValidSecret(v: string): boolean {
  return v.length >= MIN_SECRET_LEN && v.length <= MAX_SECRET_LEN && SECRET_CHARS.test(v);
}
